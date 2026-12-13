<?php

namespace App\Console\Commands;

use App\Models\Event;
use App\Models\FamilyMember;
use App\Services\Notifications\TelegramNotificationService;
use App\Services\Notifications\WebPushService;
use Illuminate\Console\Command;

class SendEventNotifications extends Command
{
    protected $signature = 'family:send-event-notifications';
    protected $description = 'Notify family members 30 minutes before scheduled events';

    public function handle(): int
    {
        $now = now();
        $from = $now->copy()->addMinutes(29);
        $to = $now->copy()->addMinutes(30);
        $events = Event::where('status', 'SCHEDULED')->whereBetween('start_at', [$from->toIso8601String(), $to->toIso8601String()])->get();
        foreach ($events as $event) {
            foreach (FamilyMember::where('family_id', $event->family_id)->where('status', 'ACTIVE')->get() as $member) {
                TelegramNotificationService::notifyEventReminder($event, $member);
            }
        }
        if (WebPushService::configured()) {
            Event::where('status', 'SCHEDULED')
                ->where('start_at', '>', $now->copy()->addMinutes(9)->toIso8601String())
                ->where('start_at', '<=', $now->copy()->addMinutes(10)->toIso8601String())
                ->each(fn (Event $event) => WebPushService::forEvent($event));
        }

        $this->info("Processed {$events->count()} upcoming events.");
        return self::SUCCESS;
    }
}
