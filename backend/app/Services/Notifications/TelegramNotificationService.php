<?php

namespace App\Services\Notifications;

use App\Jobs\TelegramNotificationJob;
use App\Models\Event;
use App\Models\Reminder;
use App\Models\FamilyMember;
use App\Models\PlannedPurchase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class TelegramNotificationService
{
    public const TYPES = [
        'EVENT_REMINDER',
        'REMINDER',
        'EVENT_CHANGED',
        'EVENT_CANCELLED',
        'AI_READY_FOR_REVIEW',
        'BUDGET_WARNING',
        'PURCHASE_DUE',
    ];

    public const SHARED_CREATIONS = ['EVENT_CREATED', 'REMINDER_CREATED', 'LIST_CREATED', 'LIST_ITEM_CREATED'];

    public static function notifySharedCreation(\Illuminate\Database\Eloquent\Model $item, FamilyMember $recipient, string $type, string $body): void
    {
        $key = strtolower($type).":{$item->id}:{$recipient->id}";
        self::dispatch($recipient->family_id, $recipient->id, $type, $key, e($body), [], now(), $item);
    }

    public static function notifyEventChanged(Event $event): void
    {
        $time = $event->start_at->copy()->setTimezone($event->timezone ?: 'Europe/Moscow')->format('d.m.Y H:i');
        self::dispatchForEvent($event, 'EVENT_CHANGED', "✏️ Событие изменено: " . e($event->title) . "\n{$time} · " . e($event->timezone));
    }

    public static function notifyEventCancelled(Event $event): void
    {
        $time = $event->start_at->copy()->setTimezone($event->timezone ?: 'Europe/Moscow')->format('d.m.Y H:i');
        self::dispatchForEvent($event, 'EVENT_CANCELLED', "❌ Событие отменено: " . e($event->title) . "\n{$time}");
    }

    public static function notifyReminderDue(Reminder $reminder): void
    {
        if ($reminder->status !== 'SCHEDULED') return;
        $recipients = FamilyMember::where('family_id', $reminder->family_id)->where('status', 'ACTIVE')->get();
        $text = self::reminderText($reminder);
        foreach ($recipients as $member) {
            // Undo restores pending deliveries without repeating an already delivered occurrence.
            if (DB::table('telegram_notifications')->where('family_id', $reminder->family_id)
                ->where('notifiable_id', $reminder->id)->where('notification_type', 'REMINDER')
                ->where('recipient_member_id', $member->id)->where('scheduled_at', $reminder->scheduled_at)
                ->where('status', 'SENT')->exists()) continue;
            $revision = (int) $reminder->notification_revision;
            $key = "reminder:{$reminder->id}:{$reminder->scheduled_at->toIso8601String()}:{$member->id}";
            if ($revision > 0) $key .= ":v{$revision}";
            self::dispatch($reminder->family_id, $member->id, 'REMINDER', $key, $text,
                ['reminder_id' => $reminder->id, 'notification_revision' => $revision], $reminder->scheduled_at, $reminder);
        }
    }

    public static function reminderText(Reminder $reminder): string
    {
        $time = $reminder->scheduled_at->copy()->setTimezone($reminder->timezone ?: 'Europe/Moscow')->format('d.m.Y H:i');
        return "🔔 Напоминание: " . e($reminder->title) . ($reminder->description ? "\n" . e($reminder->description) : '') . "\n⏰ {$time} · " . e($reminder->timezone);
    }

    public static function notifyPlannedPurchaseDue(PlannedPurchase $purchase): void
    {
        $due = $purchase->due_date?->toDateString();
        if (!$due) return;
        $text = "🛒 Скоро покупка: " . e($purchase->name) . "\nОриентировочная дата: " . $purchase->due_date->format('d.m.Y');
        if ($purchase->estimated_amount) $text .= "\nПлановая сумма: " . number_format((float) $purchase->estimated_amount, 2, ',', ' ') . ' ₽';
        foreach (FamilyMember::where('family_id', $purchase->family_id)->where('status', 'ACTIVE')->get() as $member) {
            $key = "purchase_due:{$purchase->id}:{$due}:{$member->id}";
            self::dispatch($purchase->family_id, $member->id, 'PURCHASE_DUE', $key, $text, ['planned_purchase_id' => $purchase->id], now(), $purchase);
        }
    }

    public static function notifyEventReminder(Event $event, FamilyMember $recipient): void
    {
        $time = $event->start_at->copy()->setTimezone($event->timezone ?: 'Europe/Moscow')->format('d.m.Y H:i');
        $key = "event_reminder:{$event->id}:{$event->start_at->toIso8601String()}:{$recipient->id}";
        $text = "⏰ Скоро событие: " . e($event->title) . "\n{$time} · " . e($event->timezone) . ($event->location ? "\n📍 " . e($event->location) : '');
        self::dispatch($event->family_id, $recipient->id, 'EVENT_REMINDER', $key, $text, ['event_id' => $event->id], $event->start_at, $event);
    }

    public static function notifyBudgetWarning(string $familyId, string $recipientMemberId, string $categoryName, float $spent, float $limit, float $percent): void
    {
        $key = "budget_warning:{$familyId}:" . now()->format('Y-m') . ":{$categoryName}";
        $text = "⚠️ Бюджет: категория «" . e($categoryName) . "» — потрачено " . number_format($spent, 2, ',', ' ') . " ₽ из " . number_format($limit, 2, ',', ' ') . " ₽ ({$percent}%).";
        self::dispatch($familyId, $recipientMemberId, 'BUDGET_WARNING', $key, $text, ['category' => $categoryName, 'spent' => $spent, 'limit' => $limit], now());
    }

    public static function notifyAiReady(string $familyId, string $recipientMemberId, string $receiptId): void
    {
        $key = "ai_ready:{$receiptId}";
        $text = "✅ Чек готов к проверке. Откройте Финансы → Чеки, чтобы подтвердить расходы.";
        self::dispatch($familyId, $recipientMemberId, 'AI_READY_FOR_REVIEW', $key, $text, ['receipt_id' => $receiptId], now());
    }

    private static function dispatchForEvent(Event $event, string $type, string $text): void
    {
        $recipients = FamilyMember::where('family_id', $event->family_id)->where('status', 'ACTIVE')->get();
        foreach ($recipients as $member) {
            $key = strtolower($type) . ":{$event->id}:{$event->updated_at->toIso8601String()}:{$member->id}";
            self::dispatch($event->family_id, $member->id, $type, $key, $text, ['event_id' => $event->id], now(), $event);
        }
    }

    private static function dispatch(string $familyId, string $recipientMemberId, string $type, string $key, string $text, array $payload, $scheduledAt, $notifiable = null): void
    {
        $section = FamilyMember::notificationSection($type);
        $member = FamilyMember::find($recipientMemberId);
        if (!$member || $member->family_id !== $familyId || $member->status !== 'ACTIVE'
            || ($section && !$member->canViewSection($section))) return;

        // ensure telegram_notifications row exists for idempotency + status tracking
        $exists = DB::table('telegram_notifications')->where('family_id', $familyId)->where('idempotency_key', $key)->exists();
        if (!$exists) {
            DB::table('telegram_notifications')->insert([
                'id' => (string) Str::ulid(),
                'family_id' => $familyId,
                'notification_type' => $type,
                'notifiable_id' => $notifiable?->id,
                'notifiable_type' => $notifiable ? get_class($notifiable) : null,
                'recipient_member_id' => $recipientMemberId,
                'payload' => json_encode($payload),
                'idempotency_key' => $key,
                'scheduled_at' => $scheduledAt instanceof \DateTimeInterface ? $scheduledAt : now(),
                'status' => 'PENDING',
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }

        dispatch(new TelegramNotificationJob(
            notificationType: $type,
            familyId: $familyId,
            recipientMemberId: $recipientMemberId,
            idempotencyKey: $key,
            text: $text,
            payload: $payload,
            scheduledAt: $scheduledAt instanceof \DateTimeInterface ? $scheduledAt->toIso8601String() : null,
        ))->onQueue('notifications')->afterCommit();
    }
}
