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
        $this->assertDatabaseMissing('telegram_notifications', [
            'notifiable_id' => $event->id, 'notification_type' => 'EVENT_CANCELLED',
        ]);
        $withoutDelivery = \Mockery::mock(WebPushService::class);
        $withoutDelivery->shouldNotReceive('send');
        $job->handle($withoutDelivery);
        $event->restore();
        $job->handle($webPush);
    }
}
