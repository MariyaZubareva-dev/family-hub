<?php

namespace App\Services\Notifications;

use App\Models\FamilyMember;
use App\Models\User;
use Illuminate\Database\Eloquent\Model;

class SharedCreationNotifications
{
    public static function send(string $type, string $familyId, Model $item, string $name, ?string $list = null): void
    {
        $actor = User::find($item->created_by);
        if (!$actor) {
            return;
        }

        $author = trim(($actor->first_name ?? '').' '.($actor->last_name ?? ''))
            ?: ($actor->username ?: 'Участник семьи');
        $author = mb_substr($author, 0, 100);
        $name = mb_substr($name, 0, 255);
        $list = mb_substr($list ?? '', 0, 120);
        [$title, $body] = match ($type) {
            'REMINDER_CREATED' => ['Напоминания', "{$author} добавляет напоминание «{$name}»"],
            'EVENT_CREATED' => ['Календарь', "{$author} добавляет встречу «{$name}»"],
            'LIST_CREATED' => ['Списки', "{$author} создаёт список «{$name}»"],
            'LIST_ITEM_CREATED' => ['Списки', "{$author} добавляет «{$name}» в список «{$list}»"],
        };

        $section = FamilyMember::notificationSection($type);
        $recipients = FamilyMember::where('family_id', $familyId)
            ->where('status', 'ACTIVE')->where('user_id', '!=', $actor->id)->with('user')->get()
            ->filter(fn (FamilyMember $member) => $member->canViewSection($section));

        foreach ($recipients as $member) {
            if (filled($member->user?->telegram_user_id) && $member->user->calendar_notification_channel !== 'PUSH') {
                TelegramNotificationService::notifySharedCreation($item, $member, $type, $body);
            }
        }

        if ($recipients->isNotEmpty()) {
            WebPushService::forSharedCreation($item->id, $familyId, $recipients->modelKeys(), [
                'title' => $title, 'body' => $body, 'section' => $section, 'actor_id' => $actor->id,
            ]);
        }
    }
}
