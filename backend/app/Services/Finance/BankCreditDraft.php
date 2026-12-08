<?php

namespace App\Services\Finance;

use Carbon\CarbonImmutable;

class BankCreditDraft
{
    /** Identify the columns by reconciling every payment and change in balance. */
    public function mapping(array $document): ?array
    {
        $columns = $document['column_count'];
        if (!in_array($columns, [4, 5], true)) {
            return null;
        }
        $candidates = [];
        foreach ($this->orders(range(0, $columns - 1)) as $order) {
            [$principal, $interest, $payment, $balance, $fees] = [...$order, -2];
            $map = compact('principal', 'interest', 'payment', 'balance', 'fees');
            $rows = $this->mapRows($document['rows'], $map);
            $previous = $rows[0]['balance'] + $rows[0]['principal'];
            $date = '';
            foreach ($rows as $row) {
                if ($row['date'] <= $date
                    || abs($row['payment'] - $row['principal'] - $row['interest'] - $row['fees']) > 0.021
                    || abs($previous - $row['principal'] - $row['balance']) > 0.021) {
                    continue 2;
                }
                $date = $row['date'];
                $previous = $row['balance'];
            }
            $candidates[serialize($rows)] = $map;
        }
        return count($candidates) === 1 ? reset($candidates) : null;
    }

    private function orders(array $columns): iterable
    {
        if (!$columns) {
            yield [];
            return;
        }
        foreach ($columns as $key => $column) {
            $rest = $columns;
            unset($rest[$key]);
            foreach ($this->orders($rest) as $order) {
                yield [$column, ...$order];
            }
        }
    }

    private function mapRows(array $rows, array $mapping): array
    {
        return array_map(static function (array $row) use ($mapping): array {
            $values = array_map(fn (int $index) => $index < 0 ? 0 : $row['values'][$index], $mapping);
            return ['date' => $row['date'], ...$values];
        }, $rows);
    }

    public function build(array $document, string $today, CreditSchedule $schedule): array
    {
        $mapping = $this->mapping($document);
        abort_unless($mapping && !$document['skipped_lines'], 422,
            'Не удалось однозначно прочитать все строки. Загрузите полный PDF банка с таблицей платежей.');
        $rows = $this->mapRows($document['rows'], $mapping);
        $documentDate = $document['document_date'] ?? null;
        $issueDate = $document['issue_date'] ?? null;
        if ($rows[0]['payment'] == 0) {
            $origin = array_shift($rows);
        } else {
            abort_unless($issueDate && $documentDate && $documentDate <= $rows[0]['date'] && $issueDate < $rows[0]['date'],
                422, 'Для создания кредита нужен полный PDF, в котором есть дата выдачи и первоначальная сумма.');
            $origin = ['date' => $issueDate, 'balance' => round($rows[0]['balance'] + $rows[0]['principal'], 2)];
        }
        abort_unless($rows && $origin['balance'] > 0 && $origin['date'] <= $today, 422,
            'Для создания кредита нужен полный PDF, в котором есть дата выдачи и первоначальная сумма.');

        $start = CarbonImmutable::parse($origin['date']);
        $lastDate = CarbonImmutable::parse(end($rows)['date']);
        // The schedule may contain additional payments within a month.
        $months = ($lastDate->year - $start->year) * 12 + $lastDate->month - $start->month;
        if ($lastDate->day > $start->day) {
            $months++;
        }
        abort_if($months > 600, 422, 'Срок графика превышает 600 месяцев.');

        $original = $documentDate && $documentDate < $rows[0]['date'];
        $cutoff = min($today, $documentDate ?? $today);
        $past = $origin;
        $first = $rows[0];
        $future = [];
        foreach ($rows as $row) {
            if (!$original && $row['date'] < $cutoff) {
                $past = $row;
            } else {
                $future[] = $row;
            }
        }
        abort_unless($future && $past['balance'] > 0, 422, 'В графике нет предстоящих платежей.');
        $graph = $schedule->validateGraph([
            'basis' => $original ? 'ORIGINAL' : 'BANK', 'as_of' => $past['date'], 'opening_balance' => $past['balance'],
            'rows' => $future, 'version' => 1, 'prepayment_basis' => [], 'included_payment_ids' => [],
            'rate_source' => 'ESTIMATED',
        ]);
        abort_unless($graph['complete'], 422, 'Для создания кредита нужен график до полного погашения.');

        return [
            'principal' => $origin['balance'],
            'annual_rate' => $this->estimateRate($future, $past),
            'standard_payment' => collect($future)->firstWhere('date', '>=', $today)['payment'] ?? $future[0]['payment'],
            'term_months' => max(1, $months),
            'start_date' => $origin['date'],
            'first_payment_date' => $first['date'],
            'bank_schedule' => $graph,
        ];
    }

    private function estimateRate(array $rows, array $previous): float
    {
        $rates = [];
        foreach ($rows as $row) {
            $from = CarbonImmutable::parse($previous['date']);
            $to = CarbonImmutable::parse($row['date']);
            if ($previous['balance'] > 0 && $row['interest'] > 0 && $from->year === $to->year) {
                $yearDays = $to->isLeapYear() ? 366 : 365;
                $rates[] = $row['interest'] * 100 * $yearDays / ($previous['balance'] * $from->diffInDays($to));
            }
            $previous = $row;
        }
        sort($rates);
        return min(100, round($rates[intdiv(count($rates), 2)] ?? 0, 2));
    }
}
