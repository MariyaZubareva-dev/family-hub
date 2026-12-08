<?php
namespace App\Services\Finance;
use App\Models\Credit;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\DB;

class CreditSchedule
{
    private function cents(mixed $value): int {return (int)round((float)$value*100);}
    public function invalidate(Credit $credit,string $reason='CONTRACT'): void
    {
        DB::transaction(function()use($credit,$reason){
            $locked=Credit::whereKey($credit->id)->lockForUpdate()->firstOrFail();$graph=$locked->bank_schedule;
            if(!$graph)return;
            if(($graph['stale']??false)&&($graph['stale_reason']??'CONTRACT')==='CONTRACT')$reason='CONTRACT';
            $locked->update(['bank_schedule'=>[...$graph,'stale'=>true,'stale_reason'=>$reason]]);
        });
    }
    public function prepaymentBasis(Credit $credit,string $asOf): array
    {
        return $credit->prepayments->filter(fn($p)=>$p->paid_on->toDateString()<=$asOf)->sortBy('id')->map(fn($p)=>[
            'id'=>$p->id,'date'=>$p->paid_on->toDateString(),'amount'=>$this->cents($p->amount),'mode'=>$p->recalculation_mode?:$credit->recalculation_mode,'policy'=>$p->interest_policy,
        ])->values()->all();
    }
    public function summary(Credit $credit,string $today): array
    {
        $graph=$credit->bank_schedule;$rows=$graph['rows']??[];$projection=null;$projectionError=null;
        if (($graph && ($graph['stale'] ?? false))
            || (!$graph && $credit->type === 'INSTALLMENT' && $credit->prepayments->isNotEmpty())
            || (($graph['basis'] ?? 'BANK') === 'ORIGINAL' && $credit->prepayments->isNotEmpty())) {
            try{$projection=$this->projection($credit);}
            catch(\Symfony\Component\HttpKernel\Exception\HttpException $e){$projectionError=$e->getMessage();}
        }
        $first=CarbonImmutable::parse($credit->first_payment_date)->startOfDay();
        $end=$rows?end($rows)['date']:$first->addMonthsNoOverflow(max(0,$credit->term_months-1))->toDateString();
        $paidDates=$credit->payments->pluck('paid_on')->merge($credit->prepayments->pluck('paid_on'))->map(fn($date)=>CarbonImmutable::parse($date)->toDateString());
        $candidates=$this->regularSchedule($credit,$today);$next=null;
        foreach($candidates as $row)if($row['date']>=$today&&$row['status']!=='PAID'){$next=['date'=>$row['date'],'amount'=>$row['remaining_amount'],'planned_amount'=>$row['payment'],'paid_amount'=>$row['paid_amount']];break;}
        return ['last_payment_date'=>$end,'last_paid_on'=>$paidDates->max(),'next_payment'=>$next,'bank_schedule_stale'=>(bool)($graph['stale']??false),'schedule_source'=>$graph?'BANK':'CONTRACT',
            'estimated_last_payment_date'=>$projection['last_payment_date']??null,'estimated_next_payment'=>collect($projection['rows']??[])->first(fn($r)=>$r['date']>=$today),
            'projection_error'=>$projectionError,'prepayment_breakdown'=>$projection['applied_prepayments']??[], 'projection_available'=>$projection!==null,'regular_schedule'=>$candidates,
            'payment_history'=>$credit->payments->map(fn($p)=>[...$p->toArray(),'included_in_bank_snapshot'=>$this->includedInSnapshot($credit,$p),'display_scheduled_on'=>$this->includedInSnapshot($credit,$p)?$p->paid_on->toDateString():$p->scheduled_on->toDateString()])->values()->all(),
            'bank_balance_as_of'=>$graph['as_of']??null,'bank_opening_balance'=>$graph['opening_balance']??null];
    }
    public function includedInSnapshot(Credit $credit,$payment): bool
    {
        $graph=$credit->bank_schedule;
        if(!$graph||$payment->paid_on->toDateString()>$graph['as_of'])return false;
        if(array_key_exists('included_payment_ids',$graph))return in_array($payment->id,$graph['included_payment_ids'],true);
        // Older imports did not retain the journal IDs. Only records existing before the snapshot qualify.
        return !empty($graph['saved_at'])&&$payment->created_at&&$payment->created_at->lt(CarbonImmutable::parse($graph['saved_at']));
    }
    public function regularSchedule(Credit $credit,string $today): array
    {
        $first=CarbonImmutable::parse($credit->first_payment_date)->startOfDay();$candidates=$credit->bank_schedule['rows']??[];$source=$candidates?'BANK':'CONTRACT';
        if(!$candidates)for($i=0;$i<$credit->term_months;$i++){
            $payment=(float)$credit->standard_payment;
            foreach($credit->payment_schedule??[] as $segment)if($i+1>=$segment['from_month']&&$i+1<=$segment['to_month']){$payment=(float)$segment['amount'];break;}
            $candidates[]=['date'=>$first->addMonthsNoOverflow($i)->toDateString(),'payment'=>$payment];
        }
        $dates=array_column($candidates,'date');$grouped=$credit->payments->groupBy(fn($p)=>$this->includedInSnapshot($credit,$p)?$p->paid_on->toDateString():$p->scheduled_on->toDateString());
        foreach($grouped as $date=>$payments)if(!in_array($date,$dates,true))$candidates[]=['date'=>$date,'payment'=>round((float)$payments->sum('amount'),2),'source'=>'JOURNAL'];
        $result=[];
        foreach($candidates as $row){
            $payments=$grouped->get($row['date'],collect());$paid=$this->cents($payments->sum('amount'));$planned=$this->cents($row['payment']);
            $result[]=[...$row,'source'=>$row['source']??$source,'paid_amount'=>$paid/100,'remaining_amount'=>max(0,$planned-$paid)/100,
                'status'=>$paid>=$planned?'PAID':($paid>0?'PARTIAL':($row['date']<$today?'OVERDUE':'UPCOMING')),
                'paid_on'=>$payments->max('paid_on')?->toDateString(),'payment_ids'=>$payments->pluck('id')->values()->all()];
        }
        usort($result,fn($a,$b)=>strcmp($a['date'],$b['date']));return $result;
    }
    private function calculationGraph(Credit $credit): ?array
    {
        if ($credit->bank_schedule || $credit->type !== 'INSTALLMENT' || (float) $credit->annual_rate !== 0.0) {
            return $credit->bank_schedule;
        }

        $balance = $this->cents($credit->principal);
        $first = CarbonImmutable::parse($credit->first_payment_date);
        $rows = [];
        for ($month = 0; $month < $credit->term_months && $balance > 0; $month++) {
            $payment = min($balance, $this->cents($credit->standard_payment));
            $balance -= $payment;
            $rows[] = [
                'date' => $first->addMonthsNoOverflow($month)->toDateString(),
                'payment' => $payment / 100, 'principal' => $payment / 100,
                'interest' => 0, 'fees' => 0, 'balance' => $balance / 100,
            ];
        }
        // Zero-interest agreements can have a smaller final payment from rounding.
        if ($balance > 0 && $balance <= $credit->term_months && $rows) {
            $last = array_key_last($rows);
            $rows[$last]['payment'] += $balance / 100;
            $rows[$last]['principal'] = $rows[$last]['payment'];
            $rows[$last]['balance'] = $balance = 0;
        }
        return [
            'basis' => 'INSTALLMENT', 'as_of' => min($credit->start_date->toDateString(), $first->subDay()->toDateString()),
            'opening_balance' => (float) $credit->principal, 'rows' => $rows, 'complete' => $balance === 0,
        ];
    }

    public function prepaymentBreakdown(Credit $credit, array $data, ?string $excludeId = null): array
    {
        $graph = $this->calculationGraph($credit);
        abort_unless($graph, 422, 'Сначала добавьте график банка.');
        if (($graph['basis'] ?? 'BANK') === 'BANK' && $data['paid_on'] <= $graph['as_of']) {
            return ['included_in_bank' => true];
        }

        $projection = $this->projection($credit, [...$data, 'interest_policy' => 'FROM_PREPAYMENT'], null, $excludeId);
        return $projection['applied_prepayments']['zz_scenario'];
    }

    /** Replay new prepayments against the original bank intervals, without changing the bank graph. */
    public function projection(Credit $credit,?array $scenario=null,?string $defaultPolicy=null,?string $excludeId=null): array
    {
        $graph=$this->calculationGraph($credit);
        abort_unless($graph && ($graph['complete']??false),422,'Для пересчёта даты окончания нужен полный график банка.');
        abort_if(($graph['stale']??false)&&($graph['stale_reason']??'CONTRACT')==='CONTRACT',422,'Условия кредита изменились после загрузки графика. Откройте «Данные» и загрузите новый график банка.');
        // The bank opening balance already includes every payment up to as_of.
        // Journal edits before that date must not change or block this calculation basis.
        $isOriginal = ($graph['basis'] ?? 'BANK') !== 'BANK';
        $events=$credit->prepayments->filter(fn($p)=>$isOriginal
            ? $p->paid_on->toDateString()>=$graph['as_of']
            : $p->paid_on->toDateString()>$graph['as_of'])->sortBy(fn($p)=>$p->paid_on->toDateString().$p->id)->values();
        if($excludeId!==null)$events=$events->reject(fn($p)=>$p->id===$excludeId)->values();
        if($defaultPolicy)$events=$events->map(function($p)use($defaultPolicy){$copy=clone $p;if(!$copy->interest_policy)$copy->interest_policy=$defaultPolicy;return $copy;});
        if($scenario){$event=new \App\Models\CreditPrepayment([...$scenario,'id'=>'zz_scenario']);$events=$events->push($event)->sortBy(fn($p)=>$p->paid_on->toDateString().$p->id)->values();}
        $future=[];$opening=$this->cents($graph['opening_balance']);$previous=$graph['as_of'];
        foreach ($graph['rows'] as $row) {
            $from=CarbonImmutable::parse($previous);
            $to=CarbonImmutable::parse($row['date']);
            $days=$from->diffInDays($to);
            abort_if($days<=0,422,'Даты в графике должны идти по возрастанию. Проверьте строки банка.');
            $interest=$this->cents($row['interest']);
            $dailyRate=$opening>0 ? $interest/$opening/$days : 0;
            // Use the contract rate only when it reproduces this bank row to the cent.
            $contractRate=(float)$credit->annual_rate/100/($to->isLeapYear()?366:365);
            if ($from->year===$to->year && (int)round($opening*$contractRate*$days)===$interest) {
                $dailyRate=$contractRate;
            }
            $future[]=[...$row,'previous_date'=>$previous,'days'=>$days,'daily_rate'=>$dailyRate];
            $opening=$this->cents($row['balance']);
            $previous=$row['date'];
        }
        $balance=$this->cents($graph['opening_balance']);$accrued=0.0;$scale=1.0;$cursor=$graph['as_of'];$result=[];$index=0;$lastDate=$graph['as_of'];$applied=[]; $interestOnlyNext=false;
        foreach($future as $i=>$row){
            $rate=$row['daily_rate'];
            while(isset($events[$index])&&$events[$index]->paid_on->toDateString()<$row['date']){
                $event=$events[$index++];$date=$event->paid_on->toDateString();
                $accrued+=$balance*$rate*(float)CarbonImmutable::parse($cursor)->diffInDays(CarbonImmutable::parse($date));$cursor=$date;
                $applied[$event->id]=$this->applyEvent($event,$credit,$future,$i,$date,$balance,$accrued,$scale,$interestOnlyNext);$lastDate=$date;
            }
            if($balance<=0&&round($accrued)<=0)break;
            $accrued+=$balance*$rate*(float)CarbonImmutable::parse($cursor)->diffInDays(CarbonImmutable::parse($row['date']));$cursor=$row['date'];
            $interest=(int)round($accrued);$accrued=0.0;$fees=$this->cents($row['fees']);
            $payment=min((int)round(($this->cents($row['payment'])-$fees)*$scale)+$fees,$balance+$interest+$fees);
            if ($interestOnlyNext) {
                $payment=$interest+$fees;
                $interestOnlyNext=false;
            }
            abort_if($payment<$interest+$fees,422,'Платёж не покрывает проценты и услуги. Нужен обновлённый график банка.');
            $principal=$payment-$interest-$fees;$balance-=$principal;$lastDate=$row['date'];
            $result[]=['date'=>$row['date'],'payment'=>$payment/100,'principal'=>$principal/100,'interest'=>$interest/100,'fees'=>$fees/100,'balance'=>$balance/100];
            // On a bank payment date the scheduled payment is applied before the prepayment.
            while(isset($events[$index])&&$events[$index]->paid_on->toDateString()===$row['date']){
                $event=$events[$index++];$applied[$event->id]=$this->applyEvent($event,$credit,$future,$i+1,$row['date'],$balance,$accrued,$scale,$interestOnlyNext);
            }
        }
        abort_if($index<count($events),422,'Досрочный платёж указан после расчётного погашения. Сверьте даты с банком.');
        abort_if($balance>2||round($accrued)>2,422,'Не удалось завершить расчёт. Загрузите обновлённый график банка.');
        return ['rows'=>$result,'last_payment_date'=>$lastDate,'as_of'=>$graph['as_of'],'opening_balance'=>$graph['opening_balance'],'applied_prepayments'=>$applied];
    }
    private function applyEvent($event,Credit $credit,array $future,int $i,string $date,int &$balance,float &$accrued,float &$scale,bool &$interestOnlyNext): array
    {
        $policy=$event->interest_policy??'FROM_PREPAYMENT';
        $amount=$this->cents($event->amount);$interest=$policy==='FROM_PREPAYMENT'?min($amount,(int)round($accrued)):0;
        if ($event->principal_amount !== null) {
            $interest = $amount - $this->cents($event->principal_amount);
        }
        $principal=$amount-$interest;
        abort_if($principal<=0,422,'Вся сумма уйдёт на проценты. Увеличьте сумму, чтобы уменьшить долг.');
        abort_if($principal>$balance,422,'Сумма больше оставшегося долга. Укажите меньшую сумму.');
        $balance-=$principal;$accrued=max(0,$accrued-$interest);
        if(($event->recalculation_mode?:$credit->recalculation_mode)==='PAYMENT'&&$balance>0){
            $remaining=array_slice($future,$i);abort_unless($remaining,422,'После досрочного платежа нет будущих строк графика.');
            $prior=$this->simulate($remaining,$date,$balance+$principal,(int)round($accrued)+$interest,$scale,true,$interestOnlyNext);
            $remaining=array_slice($remaining,0,count($prior['rows']));
            if ($event->interest_only_next && $date > $remaining[0]['previous_date'] && $date < $remaining[0]['date']) {
                abort_if(count($remaining)<2,422,'Для переноса основного долга нужен ещё один платёж в графике.');
                $interestOnlyNext=true;
            }
            $low=0.0;$high=$scale;
            if ($interestOnlyNext) {
                // The transition row settles accrued interest. Amortize principal from the following row.
                $date=array_shift($remaining)['date'];
                $carry=0;
                $capacity=max(array_map(fn($r)=>$this->cents($r['payment'])-$this->cents($r['fees']),$remaining));
                abort_if($capacity<=0,422,'В графике нет будущих платежей для погашения долга.');
                while ($this->simulate($remaining,$date,$balance,0,$high,false)['remaining']>0) {
                    $high*=2;
                    abort_if($high>1000000,422,'Для такого пересчёта нужен уточнённый график банка.');
                }
            } else {
                $carry=(int)round($accrued);
            }
            for($j=0;$j<65;$j++){$mid=($low+$high)/2;$trial=$this->simulate($remaining,$date,$balance,$carry,$mid,false);if($trial['remaining']>0)$low=$mid;else$high=$mid;}
            $scale=$high;
        }
        return ['paid_on'=>$date,'amount'=>$amount/100,'principal'=>$principal/100,'interest'=>$interest/100];
    }
    public function validateGraph(array $data): array
    {
        $balance=$this->cents($data['opening_balance']);$previous=$data['as_of'];
        foreach($data['rows'] as $i=>&$row){
            abort_unless($row['date']>$previous,422,'Даты графика должны идти по возрастанию и быть позже даты остатка.');
            foreach(['payment','principal','interest','fees','balance'] as $field)$row[$field]=round((float)($row[$field]??0),2);
            abort_if(abs($this->cents($row['payment'])-$this->cents($row['principal'])-$this->cents($row['interest'])-$this->cents($row['fees']))>2,422,'В строке '.($i+1).' платёж не совпадает с суммой основного долга, процентов и услуг.');
            abort_if(abs($balance-$this->cents($row['principal'])-$this->cents($row['balance']))>2,422,'В строке '.($i+1).' не сходится остаток основного долга. Проверьте исходный остаток и погашение долга.');
            $balance=$this->cents($row['balance']);$previous=$row['date'];
        }
        return [...$data,'complete'=>$balance<=2,'stale'=>false,'saved_at'=>now()->toISOString()];
    }
    public function forecast(Credit $credit,array $data,string $today): array
    {
        $explicitPolicy = isset($data['interest_policy']);
        $data['interest_policy'] ??= 'FROM_PREPAYMENT';
        if($data['interest_policy']==='AUTO'){
            $variants=[];$errors=[];
            foreach(['NEXT_PAYMENT','FROM_PREPAYMENT'] as $policy){
                try{$variants[]=$this->forecast($credit,[...$data,'interest_policy'=>$policy],$today);}
                catch(\Symfony\Component\HttpKernel\Exception\HttpException $e){if($e->getStatusCode()!==422)throw $e;$errors[]=['interest_policy'=>$policy,'message'=>$e->getMessage()];}
            }
            abort_unless($variants,422,$errors[0]['message']??'Не удалось рассчитать. Проверьте сумму и дату платежа.');
            $impact=fn($v)=>[$v['last_payment_date'],$v['payment_after'],$v['final_payment_after'],$v['interest_saved']];
            $different=count($errors)>0||(count($variants)>1&&$impact($variants[0])!==$impact($variants[1]));
            return [...$variants[0],'interest_policy'=>'AUTO','policy_variants'=>$variants,'policy_errors'=>$errors,'policy_changes_result'=>$different];
        }
        $graph=$this->calculationGraph($credit);
        abort_unless($graph && !empty($graph['rows']),422,'Сначала добавьте график банка.');
        $date=$data['paid_on'];
        abort_unless($date>=max($today,$graph['as_of']),422,'Дата расчёта не может быть раньше сегодняшнего дня и даты исходного остатка.');
        $before=$this->projection($credit,null,$explicitPolicy?$data['interest_policy']:null);
        abort_unless($date<$before['last_payment_date'],422,'Выберите дату до расчётного окончания кредита.');
        $after=$this->projection($credit,$data,$explicitPolicy?$data['interest_policy']:null);
        $original=array_values(array_filter($before['rows'],fn($row)=>$row['date']>$date));
        $rows=array_values(array_filter($after['rows'],fn($row)=>$row['date']>$date));
        $interestBefore=array_sum(array_column($before['rows'],'interest'))+array_sum(array_column($before['applied_prepayments'],'interest'));
        $interestAfter=array_sum(array_column($after['rows'],'interest'))+array_sum(array_column($after['applied_prepayments'],'interest'));
        $interval=CarbonImmutable::parse($after['last_payment_date'])->diff(CarbonImmutable::parse($before['last_payment_date']));
        $paymentBefore=$original[0]['payment']??0;$paymentAfter=$rows[0]['payment']??0;
        $lastBefore=$original?end($original)['payment']:0;$lastAfter=$rows?end($rows)['payment']:0;
        return ['kind'=>'ESTIMATE','basis'=>match($graph['basis']??'BANK'){'ORIGINAL'=>'ORIGINAL_SCHEDULE','INSTALLMENT'=>'INSTALLMENT',default=>'BANK_SCHEDULE'},'interest_policy'=>$data['interest_policy'],'recalculation_mode'=>$data['recalculation_mode'],
            'prepayment'=>$after['applied_prepayments']['zz_scenario'],'next_payment'=>$rows[0]??null,'last_payment_date'=>$after['last_payment_date'],
            'original_last_payment_date'=>$before['last_payment_date'],'payments_removed'=>count($original)-count($rows),'interest_saved'=>round($interestBefore-$interestAfter,2),'rows'=>$rows,
            'payment_before'=>$paymentBefore,'payment_after'=>$paymentAfter,'payment_reduction'=>round($paymentBefore-$paymentAfter,2),
            'remaining_payments_before'=>count($original),'remaining_payments_after'=>count($rows),
            'term_reduction_months'=>$interval->invert?0:$interval->y*12+$interval->m,'term_reduction_days'=>$interval->invert?0:$interval->d,
            'final_payment_before'=>$lastBefore,'final_payment_after'=>$lastAfter,'final_payment_reduction'=>round($lastBefore-$lastAfter,2),
            'bank_snapshot_date'=>$graph['as_of'],
            'assumptions'=>[match ($graph['basis']??'BANK') {
                'ORIGINAL' => 'Берём исходный график на дату выдачи и учитываем сохранённые досрочные платежи.',
                'INSTALLMENT' => 'Досрочный платёж по беспроцентной рассрочке полностью уменьшает основной долг.',
                default => 'Берём долг и проценты из банковского графика на '.CarbonImmutable::parse($graph['as_of'])->format('d.m.Y').'. Прошлые оплаты уже учтены в этой сумме.',
            },'Обычные платежи вносятся вовремя. Если досрочный платёж в ту же дату, сначала проходит обычный.','Это предварительная оценка. Точные суммы и даты после досрочной оплаты подтвердит банк.']];
    }
    private function simulate(array $future,string $date,int $balance,int $carry,float $scale,bool $clip,bool $interestOnlyFirst=false): array
    {
        $result=[];
        foreach($future as $i=>$row){
            if($balance<=0 && $carry<=0)break;
            $days=$i===0 ? CarbonImmutable::parse($date)->diffInDays(CarbonImmutable::parse($row['date'])) : $row['days'];
            $interest=$carry+(int)round($balance*$row['daily_rate']*$days);
            $carry=0;
            $fees=$this->cents($row['fees']);$payment=(int)round(($this->cents($row['payment'])-$fees)*$scale)+$fees;
            if ($interestOnlyFirst && $i===0) $payment=$interest+$fees;
            if($clip){abort_if($payment<$interest+$fees,422,'Платёж не покрывает проценты и услуги. Для такого графика нужен уточнённый расчёт банка.');$payment=min($payment,$balance+$interest+$fees);}
            $principal=$payment-$interest-$fees;$balance-=$principal;
            $result[]=['date'=>$row['date'],'payment'=>$payment/100,'principal'=>$principal/100,'interest'=>$interest/100,'fees'=>$fees/100,'balance'=>max(0,$balance)/100];
            if($balance<=0)break;
        }
        return ['remaining'=>$balance,'rows'=>$result];
    }
}
