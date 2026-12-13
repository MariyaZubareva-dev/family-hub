<?php

namespace App\Jobs;

use App\Models\Event;
use App\Models\FamilyMember;
use App\Models\Reminder;
use App\Services\Notifications\WebPushService;
use Carbon\CarbonImmutable;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldBeUnique;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

class WebPushReminderJob implements ShouldQueue, ShouldBeUnique
{
    use Dispatchable, InteractsWithQueue, Queueable;

    public int $tries = 3;
    public int $uniqueFor = 900;
    public array $backoff = [60, 180];

    public bool $event = false;
    public ?array $creation = null;

    public function __construct(
        public string $reminderId,
        public string $subscriptionId,
        public string $sessionHash,
        public string $memberId,
        public int $revision,
        public string $scheduledAt,
        bool $event = false,
        ?array $creation = null,
    ) {
        $this->event = $event;
        $this->creation = $creation;
    }

    public function uniqueId(): string
    {
        return $this->deliveryKey().':'.$this->revision.':'.$this->sessionHash;
    }

    private function deliveryKey(): string
    {
        if ($this->creation) {
            return 'web-push:created:'.$this->creation['section'].':'.$this->reminderId.':'.$this->subscriptionId;
        }
        return ($this->event ? 'web-push:event:' : 'web-push:').$this->reminderId.':'.$this->subscriptionId.':'.$this->scheduledAt;
    }

    public function handle(WebPushService $webPush): void
    {
        if (!WebPushService::configured() || Cache::has($this->deliveryKey())) {
            return;
        }

        $scheduledAt = CarbonImmutable::parse($this->scheduledAt);
        $member = FamilyMember::with('user')->find($this->memberId);
        if (!$member || !$member->canViewSection($this->creation['section'] ?? 'calendar')) {
            return;
        }

        if (filled($member->user?->telegram_user_id) && $member->user->calendar_notification_channel === 'TELEGRAM') {
            return;
        }

        if ($this->creation) {
            if ($member->family_id !== $this->creation['family_id'] || $member->user_id === $this->creation['actor_id']
                || $scheduledAt->lt(now()->subMinutes(15))) {
                return;
            }
            $title = $this->creation['title'];
            $body = $this->creation['body'];
        } elseif ($this->event) {
            $event = Event::find($this->reminderId);
            if (!$event || $event->family_id !== $member->family_id || $event->status !== 'SCHEDULED'
                || !$event->start_at->equalTo($scheduledAt) || $scheduledAt->lte(now())) {
                return;
            }

            $minutes = (int) ceil(now()->diffInSeconds($scheduledAt) / 60);
            $title = $event->title;
            $time = $scheduledAt->setTimezone($event->timezone ?: 'Europe/Moscow')->format('H:i');
            $body = "До начала {$minutes} мин. · Начало в {$time}";
        } else {
            $reminder = Reminder::find($this->reminderId);
            if (!$reminder || $member->family_id !== $reminder->family_id || $reminder->status !== 'SCHEDULED'
                || (int) $reminder->notification_revision !== $this->revision
                || !$reminder->scheduled_at->equalTo($scheduledAt) || $scheduledAt->lt(now()->subMinutes(15))
                || !in_array($member->id, $reminder->responsible_member_ids ?: [$reminder->responsible_member_id], true)) {
                return;
            }

            $title = $reminder->title;
            $body = mb_substr(trim($reminder->description ?? ''), 0, 500);
        }

        $subscription = DB::table('web_push_subscriptions as push')
            ->join('browser_sessions as session', 'session.token_hash', '=', 'push.session_hash')
            ->where('push.id', $this->subscriptionId)->where('push.session_hash', $this->sessionHash)
            ->where('session.user_id', $member->user_id)->where('session.expires_at', '>', now())
            ->first(['push.endpoint', 'push.p256dh', 'push.auth', 'push.updated_at']);
        if (!$subscription) {
            return;
        }

        $status = $webPush->send($subscription, [
            'title' => $title,
            'body' => $body,
            'section' => $this->creation['section'] ?? 'calendar',
            'tag' => hash('sha256', $this->deliveryKey()),
        ]);

        if ($status >= 200 && $status < 300) {
            Cache::put($this->deliveryKey(), true, now()->addDay());
        } elseif (in_array($status, [404, 410], true)) {
            DB::table('web_push_subscriptions')->where('id', $this->subscriptionId)
                ->where('session_hash', $this->sessionHash)->where('updated_at', $subscription->updated_at)->delete();
        } elseif ($status === 0 || $status === 429 || $status >= 500) {
            throw new \RuntimeException("Web Push delivery temporarily failed (status {$status}).");
        } else {
            Log::warning('Web Push delivery rejected.', ['status' => $status, 'reminder_id' => $this->reminderId]);
        }
    }
}
