<?php

namespace Tests\Feature;

use App\Jobs\WebPushReminderJob;
use App\Models\{Event, Family, FamilyMember, Reminder, User};
use App\Services\Notifications\WebPushService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\{DB, Hash, Queue};
use Tests\TestCase;

class WebPushTest extends TestCase
{
    use RefreshDatabase;

    private FamilyMember $member;
    private string $sessionHash;
    private array $subscription;

    protected function setUp(): void
    {
        parent::setUp();
        config(['webpush.public_key' => 'public', 'webpush.private_key' => 'private']);
        $user = User::create(['first_name' => 'Мария', 'email' => 'push@example.test',
            'email_verified_at' => now(), 'password' => Hash::make('test-password-1234')]);
        $family = Family::create(['name' => 'Family', 'created_by' => $user->id]);
        $this->member = FamilyMember::create(['family_id' => $family->id, 'user_id' => $user->id,
            'role' => 'ADMIN', 'status' => 'ACTIVE']);
        $token = str_repeat('a', 64);
        $this->sessionHash = hash('sha256', $token);
        DB::table('browser_sessions')->insert(['token_hash' => $this->sessionHash, 'user_id' => $user->id,
            'csrf_hash' => hash('sha256', 'csrf'), 'expires_at' => now()->addDay(), 'created_at' => now(), 'updated_at' => now()]);
        $this->withCredentials()->withUnencryptedCookie('fh_browser_session', $token);
        $this->subscription = ['endpoint' => 'https://web.push.apple.com/test',
            'keys' => ['p256dh' => str_repeat('a', 87), 'auth' => str_repeat('b', 22)]];
    }

    public function test_browser_session_and_csrf_protect_registration_and_logout_revokes_it(): void
    {
        $this->putJson('/api/v1/web-push', $this->subscription)->assertStatus(419);
        $this->withHeader('X-Family-CSRF', 'csrf')
            ->putJson('/api/v1/web-push', [...$this->subscription, 'endpoint' => 'https://push.apple.com.example.test/a'])
            ->assertUnprocessable();
        $this->putJson('/api/v1/web-push', $this->subscription)->assertOk();
        $this->getJson('/api/v1/web-push')->assertOk()->assertJsonPath('subscribed', true);
        $this->postJson('/api/v1/auth/logout')->assertOk();
        $this->assertDatabaseMissing('web_push_subscriptions', ['session_hash' => $this->sessionHash]);
    }

    public function test_scheduler_queues_push_only_for_responsible_and_job_handles_expiration(): void
    {
        $this->withHeader('X-Family-CSRF', 'csrf')->putJson('/api/v1/web-push', $this->subscription)->assertOk();
        $due = now()->startOfSecond();
        $reminder = Reminder::create(['family_id' => $this->member->family_id, 'created_by' => $this->member->user_id,
            'title' => 'Оплатить счёт', 'description' => 'До 18:00', 'scheduled_at' => $due, 'responsible_member_id' => $this->member->id,
            'responsible_member_ids' => [$this->member->id]]);
        $otherUser = User::create(['first_name' => 'Другой участник']);
        $otherMember = FamilyMember::create(['family_id' => $this->member->family_id, 'user_id' => $otherUser->id,
            'role' => 'USER', 'status' => 'ACTIVE']);
        Reminder::create(['family_id' => $this->member->family_id, 'created_by' => $this->member->user_id,
            'title' => 'Other member', 'scheduled_at' => $due, 'responsible_member_id' => $otherMember->id]);

        // SQLite compares timestamp strings, while PostgreSQL uses timestamptz.
        DB::table('reminders')->where('family_id', $this->member->family_id)
            ->update(['scheduled_at' => $due->copy()->setTimezone('Europe/Moscow')->toIso8601String()]);

        Queue::fake();
        $this->artisan('family:send-reminders')->assertSuccessful();
        Queue::assertPushed(WebPushReminderJob::class, 1);
        $job = Queue::pushed(WebPushReminderJob::class)->first();
        $this->assertSame($reminder->id, $job->reminderId);
        $this->assertSame($this->member->id, $job->memberId);

        $webPush = \Mockery::mock(WebPushService::class);
        $webPush->shouldReceive('send')->once()
            ->withArgs(fn ($row, $payload) => $row->endpoint === $this->subscription['endpoint']
                && $payload['title'] === 'Оплатить счёт' && $payload['body'] === 'До 18:00')
            ->andReturn(410);
        $job->handle($webPush);
        $this->assertDatabaseMissing('web_push_subscriptions', ['session_hash' => $this->sessionHash]);
    }

    public function test_event_push_shows_title_and_remaining_minutes_and_skips_deleted_event(): void
    {
        $this->travelTo(now()->startOfMinute());
        $this->withHeader('X-Family-CSRF', 'csrf')->putJson('/api/v1/web-push', $this->subscription)->assertOk();
        $start = now()->addMinutes(10);
        $event = Event::create(['family_id' => $this->member->family_id, 'created_by' => $this->member->user_id,
            'responsible_member_id' => $this->member->id,
            'title' => 'Семейная встреча', 'status' => 'SCHEDULED', 'start_at' => $start, 'end_at' => $start->copy()->addHour(), 'timezone' => 'Europe/Moscow']);
        DB::table('events')->where('id', $event->id)->update(['start_at' => $start->toIso8601String()]);

        Queue::fake();
        $this->artisan('family:send-event-notifications')->assertSuccessful();
        Queue::assertPushed(WebPushReminderJob::class, 1);
        $job = Queue::pushed(WebPushReminderJob::class)->first();
        $this->assertTrue($job->event);
        $webPush = \Mockery::mock(WebPushService::class);
        $webPush->shouldReceive('send')->once()
            ->withArgs(fn ($row, $payload) => $row->endpoint === $this->subscription['endpoint']
                && $payload['title'] === 'Семейная встреча' && str_starts_with($payload['body'], 'До начала 10 мин.'))
            ->andReturn(201);
        $event->delete();
        $withoutDelivery = \Mockery::mock(WebPushService::class);
        $withoutDelivery->shouldNotReceive('send');
        $job->handle($withoutDelivery);
        $event->restore();
        $job->handle($webPush);
    }

    public function test_calendar_channel_is_personal_and_applies_to_queued_jobs(): void
    {
        $path = '/api/v1/calendar-notification-channel';
        $this->withHeader('X-Family-CSRF', 'csrf');
        $this->getJson($path)->assertOk()->assertJsonPath('has_telegram', false);
        $this->patchJson($path, ['channel' => 'BOTH'])->assertUnprocessable();
        $this->member->user()->update(['telegram_user_id' => 135790]);
        $this->getJson($path)->assertOk()->assertJsonPath('channel', 'BOTH');
        $this->patchJson($path, ['channel' => 'ALL'])->assertUnprocessable();
        $this->putJson('/api/v1/web-push', $this->subscription)->assertOk();

        $reminder = Reminder::create([
            'family_id' => $this->member->family_id, 'created_by' => $this->member->user_id,
            'title' => 'Тест каналов', 'scheduled_at' => now()->addMinute(),
            'responsible_member_id' => $this->member->id,
        ])->fresh();
        $subscriptionId = DB::table('web_push_subscriptions')->where('session_hash', $this->sessionHash)->value('id');
        $pushJob = new WebPushReminderJob($reminder->id, $subscriptionId, $this->sessionHash,
            $this->member->id, (int) $reminder->notification_revision, $reminder->scheduled_at->toIso8601String());

        config(['services.telegram.bot_token' => 'test-token']);
        \Illuminate\Support\Facades\Http::fake(fn () => \Illuminate\Support\Facades\Http::response(['result' => ['message_id' => 42]]));
        $telegramJob = new \App\Jobs\TelegramNotificationJob('REMINDER', $this->member->family_id, $this->member->id,
            'test-channel', 'Тест', ['reminder_id' => $reminder->id, 'notification_revision' => (int) $reminder->notification_revision],
            $reminder->scheduled_at->toIso8601String());

        $this->patchJson($path, ['channel' => 'TELEGRAM'])->assertOk()->assertJsonPath('channel', 'TELEGRAM');
        $quietPush = \Mockery::mock(WebPushService::class);
        $quietPush->shouldNotReceive('send');
        $pushJob->handle($quietPush);
        $telegramJob->handle();
        \Illuminate\Support\Facades\Http::assertSentCount(1);

        $this->patchJson($path, ['channel' => 'PUSH'])->assertOk()->assertJsonPath('channel', 'PUSH');
        $telegramJob->handle();
        \Illuminate\Support\Facades\Http::assertSentCount(1);
        $push = \Mockery::mock(WebPushService::class);
        $push->shouldReceive('send')->once()->andReturn(201);
        $pushJob->handle($push);
        $this->getJson($path)->assertOk()->assertJsonPath('channel', 'PUSH');
    }

    public function test_store_creation_push_names_the_author_and_is_only_sent_to_other_members(): void
    {
        $path = '/api/v1/planned-purchases/store-items';
        $this->withHeader('X-Family-CSRF', 'csrf')->putJson('/api/v1/web-push', $this->subscription)->assertOk();
        Queue::fake();
        $this->postJson($path, ['name' => 'Греча'])->assertCreated();
        Queue::assertNothingPushed();

        $other = User::create(['first_name' => 'Андрей']);
        $recipient = FamilyMember::create(['family_id' => $this->member->family_id, 'user_id' => $other->id,
            'role' => 'USER', 'status' => 'ACTIVE']);
        $hash = hash('sha256', 'other-session');
        DB::table('browser_sessions')->insert(['token_hash' => $hash, 'user_id' => $other->id,
            'csrf_hash' => hash('sha256', 'other-csrf'), 'expires_at' => now()->addDay(), 'created_at' => now(), 'updated_at' => now()]);
        DB::table('web_push_subscriptions')->insert([
            'id' => (string) \Illuminate\Support\Str::ulid(), 'endpoint' => 'https://web.push.apple.com/other',
            'endpoint_hash' => hash('sha256', 'https://web.push.apple.com/other'), 'session_hash' => $hash,
            'p256dh' => str_repeat('a', 87), 'auth' => str_repeat('b', 22), 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->postJson($path, ['name' => 'Греча'])->assertCreated();
        Queue::assertPushed(WebPushReminderJob::class, 1);
        $job = Queue::pushed(WebPushReminderJob::class)->first();
        $this->assertSame($recipient->id, $job->memberId);
        $push = \Mockery::mock(WebPushService::class);
        $push->shouldReceive('send')->once()->withArgs(fn ($row, $payload) =>
            $payload['body'] === 'Мария добавляет «Греча» в список «Магазин»' && $payload['section'] === 'shopping'
        )->andReturn(201);
        $job->handle($push);
    }
}
