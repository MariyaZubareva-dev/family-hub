<?php

namespace App\Http\Middleware;

use App\Services\FamilyRealtime;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class BroadcastFamilyChange
{
    public function handle(Request $request, Closure $next): Response
    {
        $scope = match ($request->segment(3)) {
            'events', 'reminders' => 'calendar',
            'planned-purchases', 'lists', 'notes', 'ideas' => 'shopping',
            'finance', 'finances', 'credits', 'credit-prepayments', 'credit-payments' => 'finance',
            'family', 'families' => 'family',
            default => null,
        };

        if (!$scope || $request->isMethodSafe() || !FamilyRealtime::enabled()) {
            return $next($request);
        }

        $memberships = fn () => $request->user()?->familyMembers()->where('status', 'ACTIVE')->pluck('family_id');
        $before = $scope === 'family' ? $memberships() : null;
        $response = $next($request);
        if ($response->isSuccessful()) {
            $families = $memberships() ?? collect();
            foreach ($families->merge($before ?? [])->unique() as $familyId) {
                FamilyRealtime::changed($familyId, $scope);
            }
            if ($request->is('api/v1/finance/receipts/*/confirm')) {
                foreach ($families as $familyId) {
                    FamilyRealtime::changed($familyId, 'shopping');
                }
            }
        }

        return $response;
    }
}
