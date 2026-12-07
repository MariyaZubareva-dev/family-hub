<?php

namespace Tests\Feature;

use App\Models\Family;
use App\Models\FamilyInvitation;
use App\Models\FamilyMember;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Mail\Transport\ArrayTransport;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

class FamilyEmailInvitationTest extends TestCase
{
    use RefreshDatabase;

    private const INVITE = '/api/v1/family/email-invitations';
    private const PREVIEW = '/api/v1/family/invitation-link/preview';
    private const ACCEPT = '/api/v1/family/invitation-link/accept';

    private function createInvitation(): array
    {
        config(['app.key' => 'family-invite-test-key', 'app.url' => 'https://family.example.com', 'mail.default' => 'log']);
        $admin = User::create(['telegram_user_id' => 130001, 'first_name' => 'Мария']);
        $family = Family::create(['name' => 'Наша семья', 'created_by' => $admin->id]);
        FamilyMember::create(['family_id' => $family->id, 'user_id' => $admin->id, 'role' => 'ADMIN', 'status' => 'ACTIVE']);

        $response = $this->actingAs($admin)->postJson(self::INVITE, ['email' => 'New@Example.com'])
            ->assertCreated()->assertJsonPath('data.email', 'new@example.com')->assertJsonPath('data.email_sent', false);
        $link = $response->json('data.link');
        $this->assertStringStartsWith('https://family.example.com/#invite=', $link);
        parse_str(parse_url($link, PHP_URL_FRAGMENT), $fragment);

        return [$admin, $family, $response->json('data.id'), $fragment['invite'], $link];
    }

    public function test_new_email_account_can_use_the_invitation_with_its_browser_session(): void
    {
        [, $family, $id, $token, $link] = $this->createInvitation();
        $this->postJson(self::INVITE, ['email' => 'new@example.com'])->assertCreated()->assertJsonPath('data.id', $id);
        $this->getJson('/api/v1/family/invitations')->assertJsonPath('data.0.link', $link);

        $this->app['auth']->forgetGuards();
        $this->postJson(self::PREVIEW, ['token' => $token])->assertUnauthorized();

        $credentials = ['email' => 'new@example.com', 'password' => 'new-family-test-password'];
        $this->postJson('/api/v1/auth/register', $credentials + ['first_name' => 'Андрей'])->assertCreated();
        $user = User::where('email', $credentials['email'])->firstOrFail();
        $this->assertNull($user->telegram_user_id);
        $this->assertDatabaseMissing('family_members', ['user_id' => $user->id]);
        DB::table('email_verification_codes')->where('user_id', $user->id)->update([
            'code_hash' => hash('sha256', '123456'),
        ]);
        $this->postJson('/api/v1/auth/verify', ['email' => $credentials['email'], 'code' => '123456'])->assertOk();
        $login = $this->postJson('/api/v1/auth/login', $credentials)->assertOk();

        $this->withCredentials()->withUnencryptedCookie('fh_browser_session', $login->headers->getCookies()[0]->getValue())
            ->withHeader('X-Family-CSRF', $login->json('data.csrf'));
        $this->postJson(self::PREVIEW, ['token' => $token])->assertOk()
            ->assertJsonPath('data.family_name', $family->name)->assertJsonPath('data.inviter_name', 'Мария');
        $this->assertDatabaseMissing('family_members', ['user_id' => $user->id]);
        $this->postJson(self::ACCEPT, ['token' => $token])->assertOk()->assertJsonPath('data.role', 'USER');
        $this->getJson('/api/v1/me')->assertJsonPath('data.family.id', $family->id);
        $this->postJson(self::ACCEPT, ['token' => $token])->assertConflict();
        $this->assertDatabaseHas('family_invitations', ['id' => $id, 'status' => FamilyInvitation::ACCEPTED]);
    }

    public function test_invitation_email_contains_the_same_link_available_to_the_admin(): void
    {
        [, , $id, , $link] = $this->createInvitation();
        config(['mail.default' => 'test-invitations', 'mail.mailers.test-invitations' => ['transport' => 'array']]);
        $this->postJson(self::INVITE, ['email' => 'new@example.com'])->assertCreated()
            ->assertJsonPath('data.id', $id)->assertJsonPath('data.email_sent', true);

        /** @var ArrayTransport $transport */
        $transport = Mail::mailer()->getSymfonyTransport();
        $messages = $transport->messages();
        $this->assertCount(1, $messages);
        $email = $messages->first()->getOriginalMessage();
        $this->assertSame('new@example.com', $email->getTo()[0]->getAddress());
        $this->assertStringContainsString($link, $email->getTextBody());
    }

    public function test_link_rejects_mismatched_unverified_and_tampered_requests(): void
    {
        [, , $id, $token] = $this->createInvitation();
        $other = User::create(['email' => 'other@example.com', 'email_verified_at' => now(), 'first_name' => 'Другой']);
        $invitee = User::create(['email' => 'new@example.com', 'first_name' => 'Участник']);
        $this->actingAs($other)->postJson(self::PREVIEW, ['token' => $token])->assertForbidden();
        $this->actingAs($other)->postJson(self::ACCEPT, ['token' => $token])->assertForbidden();
        $this->actingAs($invitee)->postJson(self::ACCEPT, ['token' => $token])->assertForbidden();
        $invitee->update(['email_verified_at' => now()]);
        $wrongToken = substr($token, 0, -1).(str_ends_with($token, '0') ? '1' : '0');
        $this->postJson(self::ACCEPT, ['token' => $wrongToken])->assertNotFound();
        $this->postJson("/api/v1/family/invitations/{$id}/accept")->assertForbidden();
        $this->postJson(self::INVITE, ['email' => 'other@example.com'])->assertForbidden();
        $this->assertDatabaseMissing('family_members', ['user_id' => $invitee->id]);
    }

    public function test_expired_and_revoked_links_cannot_be_accepted(): void
    {
        [$admin, , $id, $token] = $this->createInvitation();
        $invitee = User::create(['email' => 'new@example.com', 'email_verified_at' => now(), 'first_name' => 'Участник']);
        FamilyInvitation::whereKey($id)->update(['expires_at' => now()->subMinute()]);
        $this->actingAs($invitee)->postJson(self::ACCEPT, ['token' => $token])
            ->assertConflict()->assertJsonPath('message', 'Срок приглашения истёк.');
        $this->actingAs($admin)->deleteJson("/api/v1/family/invitations/{$id}")->assertNoContent();
        $this->actingAs($invitee)->postJson(self::ACCEPT, ['token' => $token])->assertConflict();
        $this->assertDatabaseMissing('family_members', ['user_id' => $invitee->id]);
    }
}
