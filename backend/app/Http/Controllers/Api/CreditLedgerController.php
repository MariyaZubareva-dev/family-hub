<?php
namespace App\Http\Controllers\Api;
use App\Models\{Credit,CreditPayment,Family};
use App\Services\Finance\{BankCreditDraft,CreditPdfImporter,CreditSchedule};
use Illuminate\Http\{JsonResponse,Request};
use Illuminate\Support\Facades\DB;

class CreditLedgerController extends BaseApiController
{
    private function credit(Request $request,string $id,bool $write=false): Credit
    {
        $member=$this->membership($request);if($write)$this->assertAdmin($member);
        return Credit::where('family_id',$member->family_id)->findOrFail($id);
    }
    private function paymentData(Request $request,Credit $credit): array
    {
        $today=now($credit->family->timezone?:'Europe/Moscow')->toDateString();
        return $request->validate(['paid_on'=>['required','date_format:Y-m-d','after_or_equal:'.$credit->start_date->format('Y-m-d'),'before_or_equal:'.$today],
            'scheduled_on'=>['required','date_format:Y-m-d','after_or_equal:'.$credit->start_date->format('Y-m-d')],
            'amount'=>['required','numeric','gt:0'],'comment'=>['nullable','string','max:255']],
            ['required'=>'Заполните поле :attribute.','paid_on.before_or_equal'=>'Нельзя отметить будущую оплату как выполненную.','amount.gt'=>'Сумма платежа должна быть больше нуля.'],
            ['paid_on'=>'Дата оплаты','scheduled_on'=>'Дата по графику','amount'=>'Сумма']);
    }
    public function storePayment(Request $request,string $credit): JsonResponse
    {
        $loan=$this->credit($request,$credit,true);$data=$this->paymentData($request,$loan);
        $payment=$loan->payments()->create([...$data,'created_by'=>$request->user()->id]);
        return response()->json(['data'=>$payment],201);
    }
    private function ownedPayment(Request $request,string $id): CreditPayment
    {
        $member=$this->membership($request);$this->assertAdmin($member);
        return CreditPayment::whereHas('credit',fn($query)=>$query->where('family_id',$member->family_id))->findOrFail($id);
    }
    public function markSchedulePayment(Request $request,string $credit,CreditSchedule $schedule): JsonResponse
    {
        $loan=$this->credit($request,$credit,true);$today=now($loan->family->timezone?:'Europe/Moscow')->toDateString();
        $data=$request->validate(['scheduled_on'=>['required','date_format:Y-m-d'],'paid'=>['required','boolean'],
            'paid_on'=>['required_if:paid,true','nullable','date_format:Y-m-d','after_or_equal:'.$loan->start_date->format('Y-m-d'),'before_or_equal:'.$today],
            'base_version'=>['required','integer','min:0']]);
        DB::transaction(function()use($loan,$data,$schedule,$today,$request){
            $locked=Credit::whereKey($loan->id)->lockForUpdate()->firstOrFail();
            abort_unless((int)($locked->bank_schedule['version']??0)===(int)$data['base_version'],409,'График изменился. Обновите кредит и отметьте оплату ещё раз.');
            $row=collect($schedule->regularSchedule($locked,$today))->firstWhere('date',$data['scheduled_on']);
            if(!$data['paid']){
                if($row)$locked->payments()->whereIn('id',$row['payment_ids'])->delete();
                return;
            }
            abort_unless($row,422,'Такой даты нет в графике. Для другой даты используйте ручную запись оплаты.');
            if($row['remaining_amount']>0)$locked->payments()->create(['scheduled_on'=>$row['date'],'paid_on'=>$data['paid_on'],'amount'=>$row['remaining_amount'],'created_by'=>$request->user()->id]);
        });
        return response()->json(['data'=>$schedule->summary($loan->fresh(),$today)]);
    }
    public function updatePayment(Request $request,string $payment): JsonResponse
    {
        $row=$this->ownedPayment($request,$payment);$row->update($this->paymentData($request,$row->credit));
        return response()->json(['data'=>$row->fresh()]);
    }
    public function destroyPayment(Request $request,string $payment): JsonResponse
    {
        $this->ownedPayment($request,$payment)->delete();return response()->json([],204);
    }
    public function bankSchedule(Request $request,string $credit,CreditSchedule $schedule): JsonResponse
    {
        $loan=$this->credit($request,$credit,true);$today=now($loan->family->timezone?:'Europe/Moscow')->toDateString();
        $data=$request->validate([
            'as_of'=>['required','date_format:Y-m-d','after_or_equal:'.$loan->start_date->format('Y-m-d'),'before_or_equal:'.$today],
            'opening_balance'=>['required','numeric','gt:0'],'basis'=>['sometimes','in:BANK,ORIGINAL'],'base_version'=>['required','integer','min:0'],
            'rows'=>['required','array','min:1','max:600'],'rows.*'=>['required','array:date,payment,principal,interest,fees,balance'],
            'rows.*.date'=>['required','date_format:Y-m-d'],'rows.*.payment'=>['required','numeric','gt:0'],
            'rows.*.principal'=>['required','numeric','min:0'],'rows.*.interest'=>['required','numeric','min:0'],
            'rows.*.fees'=>['nullable','numeric','min:0'],'rows.*.balance'=>['required','numeric','min:0'],
        ]);
        $validated=$schedule->validateGraph($data);
        $loan=DB::transaction(function()use($loan,$validated,$schedule){
            $locked=Credit::whereKey($loan->id)->lockForUpdate()->firstOrFail();
            abort_unless((int)$validated['base_version']===(int)($locked->bank_schedule['version']??0),409,'График уже изменился. Обновите кредит перед сохранением.');
            if (($validated['basis'] ?? 'BANK') === 'ORIGINAL') {
                abort_unless($validated['as_of'] === $locked->start_date->toDateString()
                    && abs($validated['opening_balance'] - (float) $locked->principal) < 0.005
                    && $validated['rows'][0]['date'] === $locked->first_payment_date->toDateString(),
                    422, 'Для исходного графика укажите дату выдачи, первоначальную сумму и все платежи с первого дня по графику.');
            } else {
                abort_if($locked->prepayments()->whereDate('paid_on', '>', $validated['as_of'])->exists(), 422,
                    'Актуальный график должен учитывать последний досрочный платёж. Для графика на дату выдачи выберите «Исходный график».');
            }
            $graph=$validated;
            if (isset($locked->bank_schedule['import_hash'])) {
                $graph['import_hash'] = $locked->bank_schedule['import_hash'];
            }
            unset($graph['base_version']);$graph['version']=(int)($locked->bank_schedule['version']??0)+1;
            $graph['prepayment_basis']=$schedule->prepaymentBasis($locked,$graph['as_of']);
            $graph['included_payment_ids']=$locked->payments()->whereDate('paid_on','<=',$graph['as_of'])->pluck('id')->all();
            $locked->update(['bank_schedule'=>$graph]);return $locked;
        });
        return response()->json(['data'=>$loan->bank_schedule]);
    }
    public function forecast(Request $request,string $credit,CreditSchedule $schedule): JsonResponse
    {
        $loan=$this->credit($request,$credit);$loan->load('payments');
        $data=$request->validate(['paid_on'=>['required','date_format:Y-m-d'],'amount'=>['required','numeric','gt:0'],
            'recalculation_mode'=>['required','in:TERM,PAYMENT'],'interest_only_next'=>['sometimes','boolean'],'interest_policy'=>['sometimes','in:NEXT_PAYMENT,FROM_PREPAYMENT,AUTO']]);
        return response()->json(['data'=>$schedule->forecast($loan,$data,now($loan->family->timezone?:'Europe/Moscow')->toDateString())]);
    }
    public function importNewCredit(Request $request, CreditPdfImporter $importer, BankCreditDraft $draft, CreditSchedule $schedule): JsonResponse
    {
        $member = $this->membership($request);
        $this->assertAdmin($member);
        $options = $request->validate(['confirm' => ['sometimes', 'boolean'], 'name' => ['nullable', 'string', 'max:120']]);
        $today = now($member->family->timezone ?: 'Europe/Moscow')->toDateString();
        $bytes = $this->pdfBytes($request);
        $data = $draft->build($importer->import($bytes), $today, $schedule);
        if (!($options['confirm'] ?? false)) {
            return response()->json(['data' => $data]);
        }

        $hash = hash('sha256', $bytes);
        $loan = DB::transaction(function () use ($data, $options, $member, $hash) {
            Family::whereKey($member->family_id)->lockForUpdate()->firstOrFail();
            return Credit::where('family_id', $member->family_id)->where('bank_schedule->import_hash', $hash)->first()
                ?? Credit::create([
                    ...$data, 'bank_schedule' => [...$data['bank_schedule'], 'import_hash' => $hash],
                    'type' => 'CREDIT', 'name' => $options['name'] ?? 'Кредит',
                    'family_id' => $member->family_id, 'created_by' => $member->user_id,
                    'recalculation_mode' => 'TERM', 'status' => 'ACTIVE',
                ]);
        });
        return response()->json(['data' => $loan], $loan->wasRecentlyCreated ? 201 : 200);
    }

    public function importPdf(Request $request, string $credit, CreditPdfImporter $importer, BankCreditDraft $draft): JsonResponse
    {
        $loan = $this->credit($request, $credit, true);
        $document = $importer->import($this->pdfBytes($request));
        return response()->json(['data' => [
            ...$document, 'mapping' => $draft->mapping($document),
            'today' => now($loan->family->timezone ?: 'Europe/Moscow')->toDateString(),
        ]]);
    }

    private function pdfBytes(Request $request): string
    {
        $data=$request->validate(['pdf_data'=>['required','string','max:11200000']]);
        $parts=explode(',',$data['pdf_data'],2);
        abort_unless(count($parts)===2 && $parts[0]==='data:application/pdf;base64',422,'Выберите PDF-файл.');
        $bytes=base64_decode($parts[1],true);
        abort_unless($bytes!==false && strlen($bytes)<=8*1024*1024,422,'Выберите PDF размером до 8 МБ.');
        return $bytes;
    }
}
