<?php
use App\Http\Controllers\Api\CreditController;use App\Http\Controllers\Api\EventController;use App\Http\Controllers\Api\FamilyController;use App\Http\Controllers\Api\FinanceCoreController;use App\Http\Controllers\Api\FinanceTransactionController;use App\Http\Controllers\Api\IdeaController;use App\Http\Controllers\Api\ListController;use App\Http\Controllers\Api\ListItemController;use App\Http\Controllers\Api\NoteController;use App\Http\Controllers\Api\PlannedPurchaseController;use App\Http\Controllers\Api\ReminderController;use App\Http\Middleware\BrowserOrTelegramAuthenticate;use Illuminate\Http\Request;use Illuminate\Support\Facades\Route;
Route::post('/telegram/webhook', \App\Http\Controllers\Telegram\BotWebhookController::class);
Route::prefix('v1')->group(function(){
 Route::get('/health',fn()=>response()->json(['ok'=>true,'service'=>'family-hub-api','version'=>'0.6.0']));
 Route::middleware('throttle:10,1')->group(function () {
  Route::post('/auth/register', [\App\Http\Controllers\Api\BrowserAuthController::class, 'register']);
  Route::post('/auth/login', [\App\Http\Controllers\Api\BrowserAuthController::class, 'login']);
  Route::post('/auth/verify', [\App\Http\Controllers\Api\BrowserAuthController::class, 'verify']);
  Route::post('/auth/resend', [\App\Http\Controllers\Api\BrowserAuthController::class, 'resend'])->middleware('throttle:3,1');
  Route::post('/auth/password/reset-request', [\App\Http\Controllers\Api\BrowserAuthController::class, 'requestPasswordReset'])->middleware('throttle:3,1');
  Route::post('/auth/password/reset', [\App\Http\Controllers\Api\BrowserAuthController::class, 'resetPassword']);
});
Route::get('/auth/session', [\App\Http\Controllers\Api\BrowserAuthController::class, 'session'])->middleware('throttle:60,1');
Route::middleware(BrowserOrTelegramAuthenticate::class)->group(function () {
  Route::post('/family/invitation-link/preview', [FamilyController::class, 'previewLink'])->middleware('throttle:20,1');
  Route::post('/realtime/ticket', [\App\Http\Controllers\Api\RealtimeController::class, 'ticket'])->middleware('throttle:30,1');
  Route::get('/calendar-notification-channel', [\App\Http\Controllers\Api\WebPushController::class, 'channel']);
  Route::patch('/calendar-notification-channel', [\App\Http\Controllers\Api\WebPushController::class, 'updateChannel']);
  Route::get('/web-push', [\App\Http\Controllers\Api\WebPushController::class, 'show']);
  Route::put('/web-push', [\App\Http\Controllers\Api\WebPushController::class, 'store'])->middleware('throttle:10,1');
  Route::delete('/web-push', [\App\Http\Controllers\Api\WebPushController::class, 'destroy'])->middleware('throttle:10,1');
  Route::post('/auth/logout', [\App\Http\Controllers\Api\BrowserAuthController::class, 'logout']);
  Route::post('/auth/link-email', [\App\Http\Controllers\Api\BrowserAuthController::class, 'link'])->middleware('throttle:3,1');
});
Route::middleware([BrowserOrTelegramAuthenticate::class, \App\Http\Middleware\FamilySectionAccess::class, \App\Http\Middleware\BroadcastFamilyChange::class])->group(function(){
  Route::post('/credits/import-pdf',[\App\Http\Controllers\Api\CreditLedgerController::class,'importNewCredit'])->middleware('throttle:6,1');
  Route::get('/credits/{credit}/prepayments/preview',[\App\Http\Controllers\Api\CreditController::class,'previewPrepayment']);
  Route::post('/credits/{credit}/payments',[\App\Http\Controllers\Api\CreditLedgerController::class,'storePayment']);
  Route::put('/credits/{credit}/schedule-payment',[\App\Http\Controllers\Api\CreditLedgerController::class,'markSchedulePayment']);
  Route::patch('/credit-payments/{payment}',[\App\Http\Controllers\Api\CreditLedgerController::class,'updatePayment']);
  Route::delete('/credit-payments/{payment}',[\App\Http\Controllers\Api\CreditLedgerController::class,'destroyPayment']);
  Route::put('/credits/{credit}/bank-schedule',[\App\Http\Controllers\Api\CreditLedgerController::class,'bankSchedule']);
  Route::post('/credits/{credit}/bank-schedule/import-pdf',[\App\Http\Controllers\Api\CreditLedgerController::class,'importPdf'])->middleware('throttle:6,1');
  Route::post('/credits/{credit}/forecast',[\App\Http\Controllers\Api\CreditLedgerController::class,'forecast']);
  Route::get('/finance/cashback-banks',[\App\Http\Controllers\Api\CashbackBankController::class,'index']);
  Route::post('/finance/cashback-banks/recognize',[\App\Http\Controllers\Api\CashbackBankController::class,'recognize'])->middleware('throttle:12,1');
  Route::post('/finance/cashback-banks',[\App\Http\Controllers\Api\CashbackBankController::class,'store']);
  Route::patch('/finance/cashback-banks/{cashback}',[\App\Http\Controllers\Api\CashbackBankController::class,'update']);
  Route::delete('/finance/cashback-banks/{cashback}',[\App\Http\Controllers\Api\CashbackBankController::class,'destroy']);
  Route::get('/finance/personal',[\App\Http\Controllers\Api\PersonalFinanceController::class,'index']);
  Route::get('/finance/savings-history',[\App\Http\Controllers\Api\PersonalFinanceController::class,'familyHistory']);
  Route::post('/finance/pots',[\App\Http\Controllers\Api\PersonalFinanceController::class,'store']);
  Route::patch('/finance/pots/{pot}',[\App\Http\Controllers\Api\PersonalFinanceController::class,'update']);
  Route::post('/finance/pots/{pot}/archive',[\App\Http\Controllers\Api\PersonalFinanceController::class,'archive']);
  Route::post('/finance/pots/{pot}/movements',[\App\Http\Controllers\Api\PersonalFinanceController::class,'move']);
  Route::get('/me',function(Request $r){$u=$r->user();$m=$u->familyMembers()->where('status','ACTIVE')->with('family')->first();return response()->json(['data'=>['id'=>$u->id,'telegram_user_id'=>$u->telegram_user_id,'username'=>$u->username,'first_name'=>$u->first_name,'last_name'=>$u->last_name,'avatar_url'=>$u->avatar_url,'timezone'=>'Europe/Moscow','locale'=>$u->locale,'family'=>$m?['id'=>$m->family->id,'name'=>$m->family->name,'role'=>$m->role,'visibility'=>$m->visibleSections()]:null]]);});
  Route::post('/family/email-invitations', [FamilyController::class, 'inviteByEmail'])->middleware('throttle:10,1');
  Route::post('/family/invitation-link/accept', [FamilyController::class, 'acceptLink'])->middleware('throttle:10,1');
  Route::get('/family',[FamilyController::class,'show']);Route::patch('/family',[FamilyController::class,'update']);Route::post('/families',[FamilyController::class,'create']);Route::get('/family/invitations',[FamilyController::class,'invitations']);Route::post('/family/invitations',[FamilyController::class,'invite']);Route::delete('/family/invitations/{invitation}',[FamilyController::class,'revokeInvitation']);Route::post('/family/invitations/{invitation}/accept',[FamilyController::class,'acceptInvitation']);Route::post('/family/invite',[FamilyController::class,'invite']);Route::patch('/family/members/{member}/visibility',[FamilyController::class,'updateVisibility']);Route::patch('/family/members/{member}',[FamilyController::class,'updateMember']);Route::delete('/family/members/{member}',[FamilyController::class,'removeMember']);Route::delete('/family/membership',[FamilyController::class,'leave']);
  Route::apiResource('events',EventController::class)->only(['index','store','show','update','destroy']);Route::get('/planned-purchases/categories',[PlannedPurchaseController::class,'categories']);Route::post('/planned-purchases/categories',[PlannedPurchaseController::class,'createCategory']);Route::apiResource('planned-purchases',PlannedPurchaseController::class)->only(['index','store','update','destroy']);Route::post('/planned-purchases/{plannedPurchase}/purchased',[PlannedPurchaseController::class,'markPurchased']);Route::apiResource('reminders',ReminderController::class)->only(['index','store','update','destroy']);Route::apiResource('lists',ListController::class)->only(['index','store','update','destroy']);Route::post('/lists/{list}/items',[ListItemController::class,'store']);Route::patch('/lists/{list}/items/{item}',[ListItemController::class,'update']);Route::delete('/lists/{list}/items/{item}',[ListItemController::class,'destroy']);Route::apiResource('notes',NoteController::class)->only(['index','store','update','destroy']);Route::apiResource('ideas',IdeaController::class)->only(['index','store','update','destroy']);Route::apiResource('finances',FinanceTransactionController::class)->parameters(['finances'=>'transaction'])->only(['index','store','update','destroy']);
  Route::apiResource('planned-purchases/store-items',\App\Http\Controllers\Api\StoreListController::class)->parameters(['store-items'=>'storeItem'])->only(['index','store','update','destroy']);
  Route::apiResource('credits',CreditController::class)->only(['index','store','update','destroy']);Route::post('/credits/{credit}/prepayments',[CreditController::class,'storePrepayment']);Route::patch('/credit-prepayments/{prepayment}',[CreditController::class,'updatePrepayment']);Route::delete('/credit-prepayments/{prepayment}',[CreditController::class,'destroyPrepayment']);
   Route::get('/finance/analytics',[FinanceCoreController::class,'analytics']);Route::post('/finance/ai-review',[FinanceCoreController::class,'aiReview']);Route::get('/finance/categories',[FinanceCoreController::class,'categories']);Route::post('/finance/categories',[FinanceCoreController::class,'createCategory']);Route::get('/finance/budgets/{year}/{month}',[FinanceCoreController::class,'budget']);Route::post('/finance/budgets/save',[FinanceCoreController::class,'saveBudget']);Route::get('/finance/goals',[FinanceCoreController::class,'goals']);Route::post('/finance/goals',[FinanceCoreController::class,'createGoal']);Route::patch('/finance/goals/{goal}',[FinanceCoreController::class,'updateGoal']);Route::delete('/finance/goals/{goal}',[FinanceCoreController::class,'deleteGoal']);Route::post('/finance/goals/{goal}/contributions',[FinanceCoreController::class,'contribution']);Route::post('/finance/goals/{goal}/prices',[FinanceCoreController::class,'price']);Route::get('/finance/cards',[FinanceCoreController::class,'cards']);Route::post('/finance/cards',[FinanceCoreController::class,'createCard']);Route::delete('/finance/cards/{card}',[FinanceCoreController::class,'deleteCard']);Route::get('/finance/cashback',[FinanceCoreController::class,'cashback']);Route::post('/finance/cashback',[FinanceCoreController::class,'createCashback']);Route::get('/finance/receipts',[FinanceCoreController::class,'receipts']);Route::post('/finance/receipts',[FinanceCoreController::class,'uploadReceipt']);Route::get('/finance/receipts/{receipt}',[FinanceCoreController::class,'receiptShow']);Route::delete('/finance/receipts/{receipt}',[FinanceCoreController::class,'deleteReceipt']);Route::patch('/finance/receipts/{receipt}',[FinanceCoreController::class,'updateReceipt']);Route::post('/finance/receipts/{receipt}/retry',[FinanceCoreController::class,'retryReceipt']);Route::post('/finance/receipts/{receipt}/confirm',[FinanceCoreController::class,'confirmReceipt']);
 });
});
