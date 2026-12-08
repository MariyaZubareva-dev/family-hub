<?php

namespace App\Http\Controllers\Api;

use App\Models\Credit;
use App\Models\CreditPrepayment;
use App\Services\Finance\CreditSchedule;
use Illuminate\Support\Facades\DB;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class CreditController extends BaseApiController
{
    public function index(Request $request): JsonResponse
    {
        $membership = $this->membership($request);

        $credits = Credit::where('family_id', $membership->family_id)
            ->where('status', 'ACTIVE')
            ->with(['prepayments' => fn ($query) => $query->orderBy('paid_on'), 'payments'=>fn($query)=>$query->orderByDesc('paid_on')])
            ->orderBy('created_at')
            ->get();

        $today=now($membership->family->timezone?:'Europe/Moscow')->toDateString();
        return response()->json(['data' => $credits->map(fn($credit)=>[...$credit->toArray(),'summary'=>app(\App\Services\Finance\CreditSchedule::class)->summary($credit,$today)])]);
    }

    public function store(Request $request): JsonResponse
    {
        $membership = $this->membership($request);
        $this->assertAdmin($membership);

        $data = $request->validate([
            'type' => ['sometimes', 'in:CREDIT,INSTALLMENT'],
            'name' => ['nullable', 'string', 'max:120'],
            'principal' => ['required', 'numeric', 'gt:0'],
            'annual_rate' => ['required', 'numeric', 'min:0', 'max:100'],
            'standard_payment' => ['required', 'numeric', 'gt:0'],
            'term_months' => ['required', 'integer', 'min:1', 'max:600'],
            'payment_schedule' => ['nullable', 'array'],
            'payment_schedule.*.from_month' => ['required_with:payment_schedule', 'integer', 'min:1', 'max:600'],
            'payment_schedule.*.to_month' => ['required_with:payment_schedule', 'integer', 'min:1', 'max:600'],
            'payment_schedule.*.amount' => ['required_with:payment_schedule', 'numeric', 'gt:0'],
            'start_date' => ['required', 'date'],
            'first_payment_date' => ['required', 'date', 'after_or_equal:start_date'],
            'recalculation_mode' => ['required', 'in:TERM,PAYMENT'],
        ]);

        abort_if(($data['type'] ?? 'CREDIT') === 'INSTALLMENT' && (float)$data['annual_rate'] !== 0.0, 422, 'Для рассрочки ставка должна быть равна нулю.');

        if (!empty($data['payment_schedule'])) {
            $expectedMonth = 1;
            foreach ($data['payment_schedule'] as $index => $segment) {
                $from = (int) $segment['from_month'];
                $to = (int) $segment['to_month'];
                if ($from !== $expectedMonth) {
                    return response()->json(['message' => "Строка " . ($index + 1) . ": период должен начинаться с месяца {$expectedMonth}."], 422);
                }
                if ($from > $to) {
                    return response()->json(['message' => "Строка " . ($index + 1) . ": конец периода не может быть раньше начала."], 422);
                }
                if ($to > (int) $data['term_months']) {
                    return response()->json(['message' => "Строка " . ($index + 1) . ": период выходит за срок кредита."], 422);
                }
                $expectedMonth = $to + 1;
            }
            if ($expectedMonth !== ((int) $data['term_months'] + 1)) {
                return response()->json(['message' => 'График платежей должен охватывать все месяцы кредита.'], 422);
            }
        }

        $credit = Credit::create([
            ...$data,
            'name' => $data['name'] ?? 'Кредит',
            'family_id' => $membership->family_id,
            'created_by' => $membership->user_id,
            'status' => 'ACTIVE',
        ]);

        return response()->json(['data' => $credit->load(['prepayments' => fn ($query) => $query->orderBy('paid_on')])], 201);
    }

    public function update(Request $request, Credit $credit): JsonResponse
    {
        $membership = $this->membership($request, $credit->family_id);
        $this->assertAdmin($membership);

        $data = $request->validate([
            'name' => ['sometimes', 'string', 'max:120'],
            'principal' => ['sometimes', 'numeric', 'gt:0'],
            'annual_rate' => ['sometimes', 'numeric', 'min:0', 'max:100'],
            'standard_payment' => ['sometimes', 'numeric', 'gt:0'],
            'term_months' => ['sometimes', 'integer', 'min:1', 'max:600'],
            'payment_schedule' => ['sometimes', 'nullable', 'array'],
            'payment_schedule.*.from_month' => ['required_with:payment_schedule', 'integer', 'min:1', 'max:600'],
            'payment_schedule.*.to_month' => ['required_with:payment_schedule', 'integer', 'min:1', 'max:600'],
            'payment_schedule.*.amount' => ['required_with:payment_schedule', 'numeric', 'gt:0'],
            'start_date' => ['sometimes', 'date'],
            'first_payment_date' => ['sometimes', 'date'],
            'recalculation_mode' => ['sometimes', 'in:TERM,PAYMENT'],
            'status' => ['sometimes', 'in:ACTIVE,CLOSED'],
        ]);

        $effectiveStartDate = Carbon::parse($data['start_date'] ?? $credit->start_date);
        $effectiveFirstPaymentDate = Carbon::parse($data['first_payment_date'] ?? $credit->first_payment_date);
        if ($effectiveFirstPaymentDate->lt($effectiveStartDate)) {
            return response()->json(['message' => 'Первый платёж не может быть раньше даты договора.'], 422);
        }

        $effectiveSchedule=$data['payment_schedule']??$credit->payment_schedule;
        if(array_key_exists('payment_schedule',$data))$effectiveSchedule=$data['payment_schedule'];
        abort_if($credit->type==='INSTALLMENT' && (float)($data['annual_rate']??$credit->annual_rate)!==0.0,422,'Для рассрочки ставка должна быть равна нулю.');
        if (!empty($effectiveSchedule)) {
            $effectiveTermMonths = (int) ($data['term_months'] ?? $credit->term_months);
            $expectedMonth = 1;
            foreach ($effectiveSchedule as $index => $segment) {
                $from = (int) $segment['from_month'];
                $to = (int) $segment['to_month'];
                if ($from !== $expectedMonth) {
                    return response()->json(['message' => "Строка " . ($index + 1) . ": период должен начинаться с месяца {$expectedMonth}."], 422);
                }
                if ($from > $to) {
                    return response()->json(['message' => "Строка " . ($index + 1) . ": конец периода не может быть раньше начала."], 422);
                }
                if ($to > $effectiveTermMonths) {
                    return response()->json(['message' => "Строка " . ($index + 1) . ": период выходит за срок кредита."], 422);
                }
                $expectedMonth = $to + 1;
            }
            if ($expectedMonth !== ($effectiveTermMonths + 1)) {
                return response()->json(['message' => 'График платежей должен охватывать все месяцы кредита.'], 422);
            }
        }

        $earliestPrepayment = $credit->prepayments()->min('paid_on');
        if (isset($data['start_date']) && $earliestPrepayment
            && $effectiveStartDate->gt(Carbon::parse($earliestPrepayment))) {
            return response()->json(['message' => 'Дата договора не может быть позже уже внесённого досрочного платежа.'], 422);
        }

        DB::transaction(function () use ($credit, $data) {
            $locked = Credit::whereKey($credit->id)->lockForUpdate()->firstOrFail();
            $locked->fill($data);
            $reloadBankSchedule = $locked->isDirty(['principal', 'annual_rate', 'term_months', 'start_date', 'first_payment_date', 'payment_schedule']);
            $locked->save();
            if ($reloadBankSchedule) {
                app(CreditSchedule::class)->invalidate($locked);
            }
        });
        return response()->json(['data' => $credit->fresh()->load(['prepayments' => fn ($query) => $query->orderBy('paid_on')])]);
    }

    public function destroy(Request $request, Credit $credit): JsonResponse
    {
        $membership = $this->membership($request, $credit->family_id);
        $this->assertAdmin($membership);
        $credit->delete();
        return response()->json([], 204);
    }

    public function storePrepayment(Request $request, Credit $credit): JsonResponse
    {
        $membership = $this->membership($request, $credit->family_id);
        $this->assertAdmin($membership);

        $data = $request->validate([
            'amount' => ['required', 'numeric', 'gt:0'],
            'paid_on' => ['required', 'date', 'after_or_equal:' . $credit->start_date, 'before_or_equal:'.now($credit->family->timezone?:'Europe/Moscow')->toDateString()],
            'recalculation_mode' => ['sometimes', 'in:TERM,PAYMENT'],
            'comment' => ['nullable', 'string', 'max:255'],
            'interest_policy' => ['nullable', 'in:NEXT_PAYMENT,FROM_PREPAYMENT'],
            'principal_amount' => ['nullable', 'numeric', 'gt:0', 'decimal:0,2'],
            'automatic' => ['sometimes', 'boolean'],
            'interest_only_next' => ['sometimes', 'boolean'],
        ]);

        $prepayment = DB::transaction(function () use ($credit, $data, $membership) {
            $loan = Credit::whereKey($credit->id)->lockForUpdate()->firstOrFail();
            $values = $this->automaticPrepayment($loan, $data);
            $this->validatePrincipalAmount($values['principal_amount'] ?? null, $values['amount']);
            $payment = $loan->prepayments()->create([
                ...$values,
                'recalculation_mode' => $values['recalculation_mode'] ?? $loan->recalculation_mode,
                'created_by' => $membership->user_id,
            ]);
            app(CreditSchedule::class)->invalidate($loan, 'PREPAYMENTS');
            return $payment;
        });
        return response()->json(['data' => $prepayment], 201);
    }

    public function updatePrepayment(Request $request, CreditPrepayment $prepayment): JsonResponse
    {
        $credit = $prepayment->credit;
        $membership = $this->membership($request, $credit->family_id);
        $this->assertAdmin($membership);
        $data = $request->validate([
            'amount' => ['sometimes', 'numeric', 'gt:0'],
            'paid_on' => ['sometimes', 'date', 'after_or_equal:' . $credit->start_date, 'before_or_equal:'.now($credit->family->timezone?:'Europe/Moscow')->toDateString()],
            'recalculation_mode' => ['sometimes', 'in:TERM,PAYMENT'],
            'comment' => ['sometimes', 'nullable', 'string', 'max:255'],
            'interest_policy' => ['sometimes', 'nullable', 'in:NEXT_PAYMENT,FROM_PREPAYMENT'],
            'principal_amount' => ['nullable', 'numeric', 'gt:0', 'decimal:0,2'],
            'automatic' => ['sometimes', 'boolean'],
            'interest_only_next' => ['sometimes', 'boolean'],
        ]);
        $updated = DB::transaction(function () use ($credit, $prepayment, $data) {
            $loan = Credit::whereKey($credit->id)->lockForUpdate()->firstOrFail();
            $payment = $loan->prepayments()->whereKey($prepayment->id)->lockForUpdate()->firstOrFail();
            $values = $this->automaticPrepayment($loan, $data, $payment);
            $principal = array_key_exists('principal_amount', $values) ? $values['principal_amount'] : $payment->principal_amount;
            $this->validatePrincipalAmount($principal, $values['amount'] ?? $payment->amount);
            $payment->update($values);
            app(CreditSchedule::class)->invalidate($loan, 'PREPAYMENTS');
            return $payment;
        });
        return response()->json(['data' => $updated]);
    }

    public function previewPrepayment(Request $request, Credit $credit, CreditSchedule $schedule): JsonResponse
    {
        $this->assertAdmin($this->membership($request, $credit->family_id));
        $today = now($credit->family->timezone ?: 'Europe/Moscow')->toDateString();
        $data = $request->validate([
            'paid_on' => ['required','date_format:Y-m-d','after_or_equal:'.$credit->start_date->toDateString(),'before_or_equal:'.$today],
            'amount' => ['required','numeric','gt:0','decimal:0,2'],
            'recalculation_mode' => ['required','in:TERM,PAYMENT'],
            'editing' => ['nullable','ulid'],
            'interest_only_next' => ['sometimes', 'boolean'],
        ]);
        $payment = isset($data['editing']) ? $credit->prepayments()->findOrFail($data['editing']) : null;
        if ($payment?->principal_amount !== null && $this->samePayment($payment, $data)) {
            return response()->json(['data' => [
                'principal' => (float) $payment->principal_amount,
                'interest' => round((float) $payment->amount - (float) $payment->principal_amount, 2),
            ]]);
        }
        unset($data['editing']);
        return response()->json(['data' => $schedule->prepaymentBreakdown($credit, $data, $payment?->id)]);
    }

    private function samePayment(CreditPrepayment $payment, array $data): bool
    {
        return $payment->paid_on->toDateString() === $data['paid_on'] && (float) $payment->amount === (float) $data['amount'];
    }

    private function automaticPrepayment(Credit $loan, array $data, ?CreditPrepayment $payment = null): array
    {
        $automatic = $data['automatic'] ?? false;
        unset($data['automatic']);
        if (!$automatic) {
            return $data;
        }

        $scenario = [
            'paid_on' => Carbon::parse($data['paid_on'] ?? $payment?->paid_on)->toDateString(),
            'amount' => $data['amount'] ?? $payment?->amount,
            'interest_only_next' => $data['interest_only_next'] ?? $payment?->interest_only_next ?? false,
            'recalculation_mode' => $data['recalculation_mode'] ?? $payment?->recalculation_mode ?? $loan->recalculation_mode,
        ];
        unset($data['principal_amount'], $data['interest_policy']);
        if ($payment?->principal_amount !== null && $this->samePayment($payment, $scenario)) {
            return $data;
        }
        app(CreditSchedule::class)->prepaymentBreakdown($loan, $scenario, $payment?->id);
        return [...$data, 'interest_policy' => 'FROM_PREPAYMENT', 'principal_amount' => null];
    }

    private function validatePrincipalAmount(mixed $principal, mixed $amount): void
    {
        abort_if($principal !== null && round((float) $principal, 2) > round((float) $amount, 2),
            422, 'Сумма в основной долг не может превышать сумму оплаты.');
    }

    public function destroyPrepayment(Request $request, CreditPrepayment $prepayment): JsonResponse
    {
        $credit = $prepayment->credit;
        $membership = $this->membership($request, $credit->family_id);
        $this->assertAdmin($membership);
        $prepayment->delete();
        app(\App\Services\Finance\CreditSchedule::class)->invalidate($credit,'PREPAYMENTS');
        return response()->json([], 204);
    }
}
