<?php

namespace App\Services\Notifications;

use App\Jobs\WebPushReminderJob;
use App\Models\Event;
use App\Models\Reminder;
use Illuminate\Support\Facades\DB;
use Symfony\Component\Process\Process;

class WebPushService
{
    public static function configured(): bool
    {
        return filled(config('webpush.public_key')) && filled(config('webpush.private_key'));
    }

    public static function allowedEndpoint(string $endpoint): bool
    {
        $parts = parse_url($endpoint);
        $host = strtolower($parts['host'] ?? '');

        return ($parts['scheme'] ?? null) === 'https'
            && !isset($parts['user']) && !isset($parts['pass'])
            && !isset($parts['port']) && !isset($parts['fragment'])
            && isset($parts['path']) && $parts['path'] !== '/'
            && ($host === 'push.apple.com' || preg_match('/^(?:[a-z0-9-]+\.)+push\.apple\.com$/D', $host));
    }

    public static function forReminder(Reminder $reminder): void
    {
        if (!self::configured()) {
            return;
        }

        $ids = array_filter($reminder->responsible_member_ids ?: [$reminder->responsible_member_id]);
        foreach (self::subscriptions($reminder->family_id)->whereIn('member.id', $ids)->get() as $subscription) {
            WebPushReminderJob::dispatch($reminder->id, $subscription->id, $subscription->session_hash,
                $subscription->member_id, (int) $reminder->notification_revision, $reminder->scheduled_at->toIso8601String())
                ->onQueue('notifications')->delay($reminder->scheduled_at)->afterCommit();
        }
    }

    public static function forEvent(Event $event): void
    {
        if (!self::configured()) {
            return;
        }

        foreach (self::subscriptions($event->family_id)->get() as $subscription) {
            WebPushReminderJob::dispatch($event->id, $subscription->id, $subscription->session_hash,
                $subscription->member_id, 0, $event->start_at->toIso8601String(), true)
                ->onQueue('notifications')->afterCommit();
        }
    }

    public static function forSharedCreation(string $itemId, string $familyId, array $memberIds, array $creation): void
    {
        if (!self::configured()) {
            return;
        }

        foreach (self::subscriptions($familyId)->whereIn('member.id', $memberIds)->get() as $subscription) {
            WebPushReminderJob::dispatch($itemId, $subscription->id, $subscription->session_hash,
                $subscription->member_id, 0, now()->toIso8601String(), false, [...$creation, 'family_id' => $familyId])
                ->onQueue('notifications')->afterCommit();
        }
    }

    private static function subscriptions(string $familyId): \Illuminate\Database\Query\Builder
    {
        return DB::table('web_push_subscriptions as push')
            ->join('browser_sessions as session', 'session.token_hash', '=', 'push.session_hash')
            ->join('family_members as member', 'member.user_id', '=', 'session.user_id')
            ->where('member.family_id', $familyId)->where('member.status', 'ACTIVE')
            ->where('session.expires_at', '>', now())
            ->select(['push.id', 'push.session_hash', 'member.id as member_id']);
    }

    public function send(object $subscription, array $payload): int
    {
        if (!self::allowedEndpoint($subscription->endpoint)) {
            return 400;
        }

        $process = new Process(['node', base_path('web-push/send.mjs')]);
        $process->setTimeout(12)->setInput(json_encode([
            'subscription' => [
                'endpoint' => $subscription->endpoint,
                'keys' => ['p256dh' => $subscription->p256dh, 'auth' => $subscription->auth],
            ],
            'payload' => $payload,
            'vapidDetails' => [
                'subject' => config('webpush.subject'),
                'publicKey' => config('webpush.public_key'),
                'privateKey' => config('webpush.private_key'),
            ],
        ], JSON_THROW_ON_ERROR));
        // Process output is restricted to the HTTP status. Never log the endpoint or key material.
        try {
            $process->run();
        } catch (\RuntimeException) {
            return 0;
        }

        return $process->isSuccessful() ? (int) trim($process->getOutput()) : 0;
    }
}
