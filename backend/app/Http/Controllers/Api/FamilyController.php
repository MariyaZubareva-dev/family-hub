<?php

namespace App\Http\Controllers\Api;

use App\Jobs\SendFamilyInvitation;
use App\Models\Family;
use App\Models\FamilyInvitation;
use App\Models\FamilyMember;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

class FamilyController extends BaseApiController
{
    public function show(Request $request): JsonResponse
    {
        $m=$this->membership($request);
        $family=$m->family()->with('members.user')->firstOrFail();
        return response()->json(['data'=>$this->payload($family,$m)]);
    }

    public function update(Request $request): JsonResponse
    {
        $m=$this->membership($request); $this->assertAdmin($m);
        $data=$request->validate(['name'=>['sometimes','required','string','max:120'],'timezone'=>['sometimes','required','timezone']]);
        $m->family->update($data);
        return response()->json(['data'=>$this->payload($m->family->fresh()->load('members.user'),$m)]);
    }

    public function invitations(Request $request): JsonResponse
    {
        $user=$request->user();
        $membership=$user->familyMembers()->where('status','ACTIVE')->first();
        $query=FamilyInvitation::where('status',FamilyInvitation::PENDING)->where(function($q)use($user){
            if ($user->telegram_user_id) {
                $q->where('telegram_user_id', $user->telegram_user_id);
                if ($user->username) {
                    $q->orWhere(fn($match)=>$match->whereNull('telegram_user_id')->whereRaw('LOWER(username)=?', [mb_strtolower(ltrim($user->username,'@'))]));
                }
            } else {
                // Email-only users have no Telegram invitations; never match every NULL ID.
                $q->whereRaw('1 = 0');
            }
        });
        if($membership && $membership->role==='ADMIN'){
            $query=FamilyInvitation::where('family_id',$membership->family_id)->where('status',FamilyInvitation::PENDING);
        }
        $items=$query->where(fn($q)=>$q->whereNull('expires_at')->orWhere('expires_at','>',now()))->with(['inviter','family'])->latest()->get();
        return response()->json(['data'=>$items->map(fn (FamilyInvitation $invitation) =>
            $invitation->email ? [...$invitation->toArray(), 'link' => $this->invitationLink($invitation)] : $invitation)])
            ->header('Cache-Control', 'private, no-store');
    }

    public function invite(Request $request): JsonResponse
    {
        $m=$this->membership($request); $this->assertAdmin($m);
        $d=$request->validate([
            'telegram_user_id'=>['nullable','integer','min:1'],
            'username'=>['nullable','string','max:255'],
            'first_name'=>['nullable','string','max:255'],
        ]);
        abort_unless(!empty($d['telegram_user_id']) || !empty($d['username']),422,'Укажите Telegram ID или логин.');
        $telegramId=$d['telegram_user_id']??null;
        $username=!empty($d['username'])?ltrim(trim($d['username']),'@'):null;
        abort_unless($telegramId || $username,422,'Укажите Telegram ID или логин.');
        if($username){
            $known=User::whereRaw('LOWER(username)=?', [mb_strtolower($username)])->first();
            if($known) $telegramId=$known->telegram_user_id;
        }
        if($telegramId){
            $hasActiveMember=FamilyMember::query()->where('family_id',$m->family_id)->whereHas('user',fn($q)=>$q->where('telegram_user_id',$telegramId))->where('status','ACTIVE')->exists();
            abort_if($hasActiveMember,409,'Пользователь уже состоит в семье.');
        }
        $pending=FamilyInvitation::query()->where('family_id',$m->family_id)->where('status',FamilyInvitation::PENDING)->where(fn($q)=>$q->whereNull('expires_at')->orWhere('expires_at','>',now()))->when($telegramId,fn($q)=>$q->where('telegram_user_id',$telegramId))->when(!$telegramId&&$username,fn($q)=>$q->whereRaw('LOWER(username)=?',[mb_strtolower($username)]))->first();
        abort_if($pending,409,'Такое приглашение уже отправлено.');
        $inv=FamilyInvitation::create(['family_id'=>$m->family_id,'telegram_user_id'=>$telegramId,'username'=>$username,'first_name'=>$d['first_name']??null,'status'=>FamilyInvitation::PENDING,'invited_by'=>$m->user_id,'expires_at'=>now()->addDays(14)]);
        if($telegramId) SendFamilyInvitation::dispatch($inv->id)->onQueue('notifications')->afterCommit();
        return response()->json(['data'=>$inv->load(['inviter','family'])],201);
    }

    public function inviteByEmail(Request $request): JsonResponse
    {
        $member = $this->membership($request);
        $this->assertAdmin($member);
        $data = $request->validate([
            'email' => ['required', 'email:rfc', 'max:254'],
            'first_name' => ['nullable', 'string', 'max:255'],
        ]);
        $email = Str::lower(trim($data['email']));
        $invitation = DB::transaction(function () use ($member, $email, $data) {
            Family::whereKey($member->family_id)->lockForUpdate()->firstOrFail();
            abort_if(FamilyMember::where('family_id', $member->family_id)->where('status', 'ACTIVE')
                ->whereHas('user', fn ($query) => $query->where('email', $email))->exists(),
                409, 'Пользователь уже состоит в семье.');

            return FamilyInvitation::where('family_id', $member->family_id)->where('email', $email)
                ->where('status', FamilyInvitation::PENDING)->where('expires_at', '>', now())->latest()->first()
                ?? FamilyInvitation::create([
                    'family_id' => $member->family_id,
                    'invited_by' => $member->user_id,
                    'email' => $email,
                    'first_name' => $data['first_name'] ?? null,
                    'status' => FamilyInvitation::PENDING,
                    'expires_at' => now()->addDays(14),
                ]);
        });

        $link = $this->invitationLink($invitation);
        $sent = false;
        if (!in_array(config('mail.default'), ['log', 'array'], true)) {
            try {
                Mail::raw("Вас приглашают в семейное пространство Family Hub.\nОткройте ссылку и войдите с этим email. Ссылка действует до истечения срока приглашения.\n\n{$link}",
                    fn ($mail) => $mail->to($email)->subject('Приглашение в семью — Family Hub'));
                $sent = true;
            } catch (\Exception) {
                // Leave the link available for manual sharing even when email delivery fails.
            }
        }

        return response()->json(['data' => [...$invitation->toArray(), 'link' => $link, 'email_sent' => $sent]], 201)
            ->header('Cache-Control', 'private, no-store');
    }

    public function previewLink(Request $request): JsonResponse
    {
        $invitation = $this->resolveLink($request);
        $this->assertPending($invitation);
        abort_if($request->user()->familyMembers()->where('status', 'ACTIVE')->exists(),
            409, 'Вы уже состоите в семье.');

        return response()->json(['data' => [
            'family_name' => $invitation->family->name,
            'inviter_name' => $invitation->inviter->first_name ?: 'Администратор семьи',
            'expires_at' => $invitation->expires_at,
        ]])->header('Cache-Control', 'private, no-store');
    }

    public function acceptLink(Request $request): JsonResponse
    {
        $invitation = $this->resolveLink($request);

        return response()->json(['data' => $this->joinFamily($invitation, $request->user())->load('user')]);
    }

    private function invitationToken(FamilyInvitation $invitation): string
    {
        $key = (string) config('app.key');
        abort_if($key === '', 503, 'Ссылки-приглашения пока недоступны.');
        $signature = hash_hmac('sha256', "family-invitation:v1:{$invitation->id}:{$invitation->email}", $key);

        return $invitation->id.'.'.$signature;
    }

    private function invitationLink(FamilyInvitation $invitation): string
    {
        return rtrim(config('app.url'), '/').'/#invite='.$this->invitationToken($invitation);
    }

    private function resolveLink(Request $request): FamilyInvitation
    {
        $data = $request->validate([
            'token' => ['required', 'string', 'regex:/^(?i:[0-9A-HJKMNP-TV-Z]{26})\.[a-f0-9]{64}$/D'],
        ], ['token.*' => 'Ссылка-приглашение недействительна.']);
        [$id] = explode('.', $data['token'], 2);
        $invitation = FamilyInvitation::find($id);
        abort_unless($invitation?->email && hash_equals($this->invitationToken($invitation), $data['token']),
            404, 'Ссылка-приглашение недействительна.');
        $user = $request->user();
        abort_unless($user->email_verified_at && Str::lower((string) $user->email) === $invitation->email,
            403, 'Войдите с подтверждённым email, на который отправили приглашение.');

        return $invitation;
    }

    public function revokeInvitation(Request $request, FamilyInvitation $invitation): JsonResponse
    {
        $membership = $this->membership($request, $invitation->family_id);
        $this->assertAdmin($membership);
        $revoked = FamilyInvitation::whereKey($invitation->id)->where('status', FamilyInvitation::PENDING)
            ->update(['status' => FamilyInvitation::REVOKED]);
        abort_unless($revoked, 409, 'Приглашение уже обработано.');

        return response()->json([], 204);
    }

    public function acceptInvitation(Request $request, FamilyInvitation $invitation): JsonResponse
    {
        $user = $request->user();
        $validId = $invitation->telegram_user_id && (int) $invitation->telegram_user_id === (int) $user->telegram_user_id;
        $validUsername = !$invitation->telegram_user_id && $user->username && $invitation->username
            && mb_strtolower(ltrim($user->username, '@')) === mb_strtolower(ltrim($invitation->username, '@'));
        abort_unless(!$invitation->email && ($validId || $validUsername), 403);

        return response()->json(['data' => $this->joinFamily($invitation, $user)->load('user')]);
    }

    private function assertPending(FamilyInvitation $invitation): void
    {
        abort_unless($invitation->status === FamilyInvitation::PENDING, 409, 'Приглашение недействительно.');
        abort_if($invitation->expires_at && $invitation->expires_at->isPast(), 409, 'Срок приглашения истёк.');
    }

    private function joinFamily(FamilyInvitation $invitation, User $user): FamilyMember
    {
        return DB::transaction(function () use ($invitation, $user) {
            $current = User::whereKey($user->id)->lockForUpdate()->firstOrFail();
            $locked = FamilyInvitation::whereKey($invitation->id)->lockForUpdate()->firstOrFail();
            $this->assertPending($locked);
            if ($locked->email) {
                abort_unless($current->email_verified_at && Str::lower((string) $current->email) === $locked->email, 403,
                    'Войдите с подтверждённым email, на который отправили приглашение.');
            } elseif (!$locked->telegram_user_id) {
                $locked->telegram_user_id = $current->telegram_user_id;
            }
            abort_if($current->familyMembers()->where('status', 'ACTIVE')->exists(), 409, 'Вы уже состоите в семье.');

            $member = FamilyMember::firstOrNew(['family_id' => $locked->family_id, 'user_id' => $current->id]);
            $member->fill(['status' => 'ACTIVE', 'role' => 'USER', 'invited_by' => $locked->invited_by,
                'joined_at' => $member->joined_at ?? now()])->save();
            $locked->fill(['status' => FamilyInvitation::ACCEPTED, 'accepted_at' => now()])->save();

            return $member;
        });
    }

    public function updateVisibility(Request $request, FamilyMember $member): JsonResponse
    {
        $actor = $this->membership($request, $member->family_id);
        $this->assertAdmin($actor);
        $data = $request->validate([
            'visibility' => ['required', 'array:calendar,shopping,finance', 'min:1'],
            'visibility.*' => ['required', 'boolean'],
        ]);
        DB::transaction(function () use ($member, $data) {
            $locked = FamilyMember::whereKey($member->id)->lockForUpdate()->firstOrFail();
            abort_unless($locked->status === 'ACTIVE', 422, 'Участник больше не состоит в семье.');
            abort_if($locked->role === 'ADMIN', 422, 'Администратору доступны все разделы. Сначала измените его роль на «Участник».');
            $locked->update(['section_visibility' => array_replace($locked->visibleSections(), array_map(fn ($value) => (bool) $value, $data['visibility']))]);
        });
        $family = $actor->family()->with('members.user')->firstOrFail();
        return response()->json(['data' => $this->payload($family, $actor)]);
    }

    public function updateMember(Request $request, FamilyMember $member): JsonResponse { $m=$this->membership($request,$member->family_id); $this->assertAdmin($m); abort_if($member->family_id!==$m->family_id,404); $d=$request->validate(['role'=>['required','in:ADMIN,USER'],'status'=>['sometimes','in:ACTIVE,INACTIVE']]); $member=DB::transaction(function()use($member,$d){ $member=FamilyMember::whereKey($member->id)->lockForUpdate()->firstOrFail(); $removesAdmin=$member->role==='ADMIN' && (($d['role']??'ADMIN')!=='ADMIN'||($d['status']??'ACTIVE')!=='ACTIVE'); if($removesAdmin)$this->assertNotLastAdmin($member->family_id); $member->update($d); return $member; }); return response()->json(['data'=>$member->fresh()->load('user')]); }
    public function removeMember(Request $request, FamilyMember $member): JsonResponse { $m=$this->membership($request,$member->family_id); $this->assertAdmin($m); abort_if($member->family_id!==$m->family_id,404); DB::transaction(function()use($member){ $member=FamilyMember::whereKey($member->id)->lockForUpdate()->firstOrFail(); if($member->role==='ADMIN')$this->assertNotLastAdmin($member->family_id); $member->update(['status'=>'INACTIVE']); }); return response()->json([],204); }
    public function leave(Request $request): JsonResponse { $member=$this->membership($request); DB::transaction(function()use($member){ $member=FamilyMember::whereKey($member->id)->lockForUpdate()->firstOrFail(); if($member->role==='ADMIN')$this->assertNotLastAdmin($member->family_id); $member->update(['status'=>'INACTIVE']); }); return response()->json([],204); }
    public function create(Request $request): JsonResponse
    {
        $data = $request->validate(['name' => ['required', 'string', 'max:120']]);
        [$family, $member] = DB::transaction(function () use ($request, $data) {
            $user = User::whereKey($request->user()->id)->lockForUpdate()->firstOrFail();
            abort_if($user->familyMembers()->where('status', 'ACTIVE')->exists(), 409, 'Вы уже состоите в семье.');
            $family = Family::create(['name' => $data['name'], 'status' => 'ACTIVE', 'created_by' => $user->id]);
            $member = FamilyMember::create(['family_id' => $family->id, 'user_id' => $user->id,
                'role' => 'ADMIN', 'status' => 'ACTIVE', 'joined_at' => now()]);

            return [$family, $member];
        });

        return response()->json(['data' => $this->payload($family->load('members.user'), $member)], 201);
    }
    private function assertNotLastAdmin(string $familyId): void { $admins=FamilyMember::where('family_id',$familyId)->where('status','ACTIVE')->where('role','ADMIN')->orderBy('id')->lockForUpdate()->get(['id'])->count(); abort_if($admins<=1,422,'The last administrator cannot be removed or demoted.'); }
    private function payload(Family $family,FamilyMember $m): array { return ['id'=>$family->id,'name'=>$family->name,'timezone'=>$family->timezone??'Europe/Moscow','status'=>$family->status,'my_role'=>$m->role,'my_visibility'=>$m->visibleSections(),'current_member_id'=>$m->id,'members'=>$family->members->where('status','ACTIVE')->values()->map(fn($x)=>['id'=>$x->id,'role'=>$x->role,'visibility'=>$x->visibleSections(),'status'=>$x->status,'joined_at'=>$x->joined_at,'user'=>$x->user])]; }
}
