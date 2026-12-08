import {useEffect,useId,useRef,useState, type FormEvent} from 'react'
import {Field,Help,Modal,request} from './FinanceScreen'
import './credits.css'
import CreditPdfUpload, {CreditFilePicker} from './CreditPdfUpload'
import CreditRegularSchedule, {rowsFor} from './CreditRegularSchedule'

const today=()=>new Date().toLocaleDateString('sv-SE')
const money=(v:unknown)=>`${Number(v||0).toLocaleString('ru-RU',{maximumFractionDigits:2})} ₽`
const date=(v:string)=>v?new Date(v.slice(0,10)+'T12:00:00').toLocaleDateString('ru-RU'):'—'
const errorText=(e:unknown)=>e instanceof Error?e.message:'Не удалось сохранить данные.'
export function CreditActionIcon({kind}:{kind:'edit'|'delete'|'save'}){
  return <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={kind==='edit'?'m12.5 3.5 4 4 M3 17l4.5-1L17 6.5a2.8 2.8 0 0 0-4-4L3.5 12 3 17Z':kind==='delete'?'M3 5h14 M7 5V3h6v2 M5 5l1 12h8l1-12 M8 8v6 M12 8v6':'m4 10 4 4 8-8'}/></svg>
}
type Row={date:string;payment:number;principal:number;interest:number;fees:number;balance:number}
export function parseBankRows(text:string):Row[]{
  const lines=text.trim().split(/\r?\n/).filter(l=>l.trim())
  if(!lines.length)throw new Error('Добавьте строки графика.')
  return lines.map((line,index)=>{
    const cells=line.split(line.includes('\t')?'\t':';').map(v=>v.trim())
    if(cells.length!==6)throw new Error(`Строка ${index+1}: нужны шесть столбцов, разделённых точкой с запятой или табуляцией.`)
    let d=cells[0];if(/^\d{2}\.\d{2}\.\d{4}$/.test(d))d=d.split('.').reverse().join('-')
    const values=cells.slice(1).map(v=>Number(v.replace(/[\s\u00a0₽]/g,'').replace(',','.')))
    if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||values.some((v,i)=>!Number.isFinite(v)||v<0||(i===0&&v===0))||cells.slice(1).some(v=>!v))throw new Error(`Строка ${index+1}: проверьте дату и суммы.`)
    return {date:d,payment:values[0],principal:values[1],interest:values[2],fees:values[3],balance:values[4]}
  })
}
function GraphTable({rows}:{rows:Row[]}){return <div className="credit-table-scroll" tabIndex={0} aria-label="График платежей"><table className="credit-table"><thead><tr><th>Дата</th><th>Платёж</th><th>Долг</th><th>Проценты</th><th>Услуги</th><th>Остаток</th></tr></thead><tbody>{rows.map((r,i)=><tr key={i}><td>{date(r.date)}</td>{[r.payment,r.principal,r.interest,r.fees,r.balance].map((v,j)=><td key={j}>{money(v)}</td>)}</tr>)}</tbody></table></div>}
export default function CreditTools({credit,admin,onSaved}:{credit:any;admin:boolean;onSaved:()=>Promise<void>}){
  const [editing,setEditing]=useState<any>(null),[deleting,setDeleting]=useState<any>(null),[graph,setGraph]=useState<'data'|'forecast'|null>(null),[forecast,setForecast]=useState(false),[tab,setTab]=useState('graph'),[requested,setRequested]=useState<{date:string;id:number}|null>(null)
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const remove=async()=>{setBusy(true);setError('');try{await request(`/${deleting.kind==='prepayment'?'credit-prepayments':'credit-payments'}/${deleting.id}`,'DELETE');setDeleting(null);await onSaved();setNotice('Запись оплаты удалена.')}catch(e){setError(errorText(e))}finally{setBusy(false)}}
  const summary=credit.summary,bank=credit.bank_schedule,next=summary?.next_payment
  const bankNeedsUpdate=Boolean(bank?.stale&&(bank.stale_reason??'CONTRACT')==='CONTRACT')
  const graphAction=bank?'Обновить график банка':'Загрузить график банка'
  const openBankFromForecast=()=>{setForecast(false);setGraph('forecast')}
  const closeBankEditor=()=>{setGraph(null);if(graph==='forecast')setForecast(true)}
  const estimatedNext=summary?.estimated_next_payment
  const original=bank?.basis==='ORIGINAL'
  const end=summary?.estimated_last_payment_date||summary?.last_payment_date||bank?.rows.at(-1)?.date
  const history=[...(summary?.payment_history||credit.payments||[]).map((p:any)=>({...p,scheduled_on:p.display_scheduled_on||p.scheduled_on,kind:'monthly'})),...(credit.prepayments||[]).map((p:any)=>({...p,kind:'prepayment'}))].sort((a,b)=>b.paid_on.localeCompare(a.paid_on))
  const splitFor=(payment:any)=>payment.principal_amount!=null
    ? {principal:Number(payment.principal_amount),interest:Number(payment.amount)-Number(payment.principal_amount)}
    : summary?.prepayment_breakdown?.[payment.id]
  const isIncluded=(payment:any)=>bank&&!original&&payment.kind==='prepayment'&&payment.paid_on<=bank.as_of
  const markNext=()=>{if(!next)return;if(rowsFor(credit).some(r=>r.date===next.date))setRequested({date:next.date,id:Date.now()});else setEditing({paid_on:today(),scheduled_on:next.date,amount:next.amount,period_locked:true})}
  return <div className="f-stack credit-tools credit-dashboard">
    <section className="card credit-overview"><div className="credit-overview-heading"><span>{original?'Следующий платёж по исходному графику':'Следующий платёж'}</span><span className="credit-date-chip">{next?date(next.date):'Нет предстоящих'}</span></div><strong className="credit-hero-amount">{next?money(next.planned_amount??next.amount):'—'}</strong>
      {Number(next?.paid_amount)>0&&<div className="credit-remaining">Внесено {money(next.paid_amount)} · осталось {money(next.amount)}</div>}
      <div className="credit-key-metrics"><div><small>{bank&&!original?`Долг на ${date(bank.as_of)}`:'Сумма кредита'}</small><b>{money(bank?.opening_balance??credit.principal)}</b></div><div><small>{summary?.estimated_last_payment_date?'Погашение · прогноз':summary?.projection_error?'Исходная дата · прогноз недоступен':'Погашение по графику'}</small><b>{date(end)}</b></div></div>
      {estimatedNext&&<div className="f-row credit-estimated-payment"><span>Ближайший платёж · прогноз</span><b>{money(estimatedNext.payment)} · {date(estimatedNext.date)}</b></div>}
      {admin&&next&&<button className="button primary credit-pay-next" onClick={markNext}>Отметить оплату</button>}
      <div className="credit-quick-actions">{admin&&<button className="button secondary" onClick={()=>setEditing({kind:'prepayment',paid_on:today(),amount:'',recalculation_mode:credit.recalculation_mode,interest_policy:[...(credit.prepayments||[])].reverse().find((p:any)=>p.interest_policy)?.interest_policy||'',comment:''})}>Досрочный платёж</button>}<button className="button secondary" aria-label="Расчёт досрочного погашения" onClick={()=>setForecast(true)}>Калькулятор</button>
        {admin&&(!bank?.complete||bankNeedsUpdate)&&<button type="button" className="button secondary credit-upload-graph" onClick={()=>setGraph('data')}>{graphAction}</button>}
      </div>
      {bank&&<div className="credit-bank-confirmation"><span aria-hidden="true">✓</span><span>{original?'Исходный график. Досрочки из истории учитываются в прогнозе.':`Платежи до ${date(bank.as_of)} уже учтены`}</span></div>}
      {summary?.projection_error&&<p className="credit-calculation-note" role="status">{summary.projection_error}</p>}
    </section>
    {error&&!deleting&&<p role="alert">{error}</p>}
    <section className="card credit-ledger"><div className="credit-view-tabs" role="tablist" aria-label="Кредит">{[['graph','График'],['history','История'],['data','Данные']].map(([key,label])=><button id={`credit-tab-${key}`} key={key} role="tab" aria-selected={tab===key} aria-controls={`credit-panel-${key}`} onClick={()=>setTab(key)}>{label}</button>)}</div>
      <div hidden={tab!=='graph'} role="tabpanel" id="credit-panel-graph" aria-labelledby="credit-tab-graph"><CreditRegularSchedule credit={credit} admin={admin} onSaved={onSaved} onEdit={setEditing} requested={requested}/></div>
      <div hidden={tab!=='history'} role="tabpanel" id="credit-panel-history" aria-labelledby="credit-tab-history">
        <div className="credit-list-heading"><h3>История оплат</h3>{admin&&<button className="credit-text-action" aria-label="＋ Ежемесячный платёж" onClick={()=>setEditing({paid_on:today(),scheduled_on:'',amount:'',comment:''})}>Добавить запись</button>}</div>
        {bank&&!original&&<div className="credit-history-opening"><b>До {date(bank.as_of)}</b><span>Банк уже учёл платежи до этой даты. Повторно отмечать их не нужно.</span></div>}
        {history.map((p:any)=><div className="credit-history-row" key={p.id}><span className="credit-history-icon" aria-hidden="true">✓</span><div className="credit-history-description"><strong>{p.kind==='prepayment'?'Досрочный платёж':'Оплата'}</strong><small>{date(p.paid_on)}{p.kind==='prepayment'?` · ${(p.recalculation_mode||credit.recalculation_mode)==='TERM'?'Уменьшение срока':'Уменьшение платежа'}`:p.included_in_bank_snapshot?' · Учтено банком':` · за ${date(p.scheduled_on)}`}</small>{splitFor(p)&&<small>В основной долг {money(splitFor(p).principal)} · проценты {money(splitFor(p).interest)}</small>}{!splitFor(p)&&isIncluded(p)&&<small>Учтено в графике банка</small>}{p.comment&&<small>{p.comment}</small>}</div><b>{money(p.amount)}</b>{admin&&<button className="credit-icon-button" aria-label={`Изменить ${p.kind==='prepayment'?'досрочный платёж':'оплату'} от ${date(p.paid_on)}`} onClick={()=>setEditing(p)}><CreditActionIcon kind="edit"/></button>}</div>)}
        {!history.length&&!bank&&<p className="f-empty">Здесь появятся сохранённые оплаты.</p>}
      </div>
      <div hidden={tab!=='data'} role="tabpanel" id="credit-panel-data" aria-labelledby="credit-tab-data"><div className="credit-list-heading"><h3>Данные кредита</h3></div><div className="f-row"><span>Платёж по договору</span><b>{money(credit.standard_payment)}</b></div><div className="f-row"><span>Первый платёж</span><b>{date(credit.first_payment_date)}</b></div><div className="f-row"><span>Дата полного погашения</span><b>{date(bank?.rows.at(-1)?.date||end)}</b></div>
        <div className="credit-bank-source"><div><strong>График банка</strong><small>{bank?`${bank.rows.length} платежей · на ${date(bank.as_of)}`:'PDF или CSV с суммами и процентами'}</small></div>{admin&&<button className="button secondary" onClick={()=>setGraph('data')}>{bank?'Обновить график':'Добавить график'}</button>}</div>
        {bank&&<details><summary>Исходные суммы банка</summary><GraphTable rows={bank.rows}/></details>}
      </div>
    </section>
    <p role="status" className="credit-pdf-note" hidden={!notice}>{notice}</p>
    {editing&&<PaymentEditor key={editing.id||editing.kind||'new'} credit={credit} value={editing} onDelete={()=>{setDeleting({...editing,kind:editing.kind||'monthly'});setEditing(null);setError('')}} onClose={()=>setEditing(null)} onSaved={async()=>{setEditing(null);await onSaved();setNotice('Платёж сохранён.')}}/>}
    {deleting&&<Modal title="Удалить платёж?" onClose={()=>setDeleting(null)} busy={busy}><p>Удалить запись на {money(deleting.amount)} от {date(deleting.paid_on)}?</p>{error&&<p role="alert">{error}</p>}<button className="button primary" disabled={busy} onClick={()=>void remove()}>Удалить платёж</button></Modal>}
    {graph&&<BankEditor credit={credit} onClose={closeBankEditor} onSaved={async()=>{await onSaved();closeBankEditor()}}/>}
    {forecast&&<Forecast credit={credit} bankNeedsUpdate={bankNeedsUpdate} graphAction={graphAction} onOpenBank={admin?openBankFromForecast:undefined} onClose={()=>setForecast(false)}/>}
  </div>
}
function canHaveTransition(credit:any,mode:string,paidOn:string){
  const graph=credit.bank_schedule
  return credit.type==='CREDIT' && mode==='PAYMENT' && graph?.rows?.length && paidOn>graph.as_of &&
    paidOn<graph.rows[graph.rows.length-1].date && !graph.rows.some((row:Row)=>row.date===paidOn)
}
function TransitionOption({checked,onChange}:{checked:boolean;onChange:(value:boolean)=>void}){
  return <label className="credit-check"><input type="checkbox" checked={checked} onChange={event=>onChange(event.target.checked)}/>По графику банка в ближайшем платеже только проценты</label>
}
function PaymentEditor({credit,value,onClose,onSaved,onDelete}:{credit:any;value:any;onClose:()=>void;onSaved:()=>Promise<void>;onDelete?:()=>void}){
  const early=value.kind==='prepayment'
  const amountHintId=useId()
  const [form,setForm]=useState({...value,paid_on:value.paid_on?.slice(0,10),scheduled_on:value.scheduled_on?.slice(0,10)})
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const [preview,setPreview]=useState<{principal?:number;interest?:number;included_in_bank?:boolean}|null>(null)
  const [previewError,setPreviewError]=useState('')
  const mode=form.recalculation_mode||credit.recalculation_mode
  const transitionAvailable=canHaveTransition(credit,mode,form.paid_on)
  const interestOnly=transitionAvailable && Boolean(form.interest_only_next)

  useEffect(()=>{
    setPreview(null);setPreviewError('')
    if(!early||!form.paid_on||Number(form.amount)<=0||form.paid_on>today())return
    const params=new URLSearchParams({paid_on:form.paid_on,amount:String(form.amount),recalculation_mode:mode})
    if(interestOnly)params.set('interest_only_next','1')
    if(value.id)params.set('editing',value.id)
    let active=true
    const timer=window.setTimeout(async()=>{
      try{
        const result=await request(`/credits/${credit.id}/prepayments/preview?${params}`)
        if(active)setPreview(result.data)
      }catch(error){if(active)setPreviewError(errorText(error))}
    },250)
    return()=>{active=false;window.clearTimeout(timer)}
  },[early,credit.id,value.id,form.paid_on,form.amount,mode,interestOnly])

  const save=async(e:FormEvent)=>{
    e.preventDefault();setBusy(true);setError('')
    try{
      const path=value.id?`/${early?'credit-prepayments':'credit-payments'}/${value.id}`:`/credits/${credit.id}/${early?'prepayments':'payments'}`
      await request(path,value.id?'PATCH':'POST',{
        paid_on:form.paid_on,amount:Number(form.amount),
        ...(early?{recalculation_mode:mode,automatic:true,...(interestOnly||value.interest_only_next?{interest_only_next:interestOnly}:{})}:{scheduled_on:form.scheduled_on,comment:form.comment||null}),
      })
      await onSaved()
    }catch(error){setError(errorText(error))}finally{setBusy(false)}
  }

  return <Modal title={early?(value.id?'Изменить досрочный платёж':'Досрочный платёж'):value.id?'Изменить оплату':'Ежемесячный платёж'} onClose={onClose} busy={busy}>
    <form className="f-form" onSubmit={save}>
      <div className="f-form-fields">
        <Field label="Дата оплаты"><input required type="date" min={credit.start_date?.slice(0,10)} max={today()} value={form.paid_on} onChange={e=>setForm({...form,paid_on:e.target.value})}/></Field>
        {!early&&<Field label="Дата по графику"><input required type="date" min={credit.start_date?.slice(0,10)} value={form.scheduled_on} readOnly={!!value.period_locked} onChange={e=>{
          const row=credit.bank_schedule?.rows.find((r:Row)=>r.date===e.target.value)
          setForm({...form,scheduled_on:e.target.value,...(!value.id&&row?{amount:Math.max(0,Math.round((row.payment-(credit.payments||[]).filter((p:any)=>p.scheduled_on?.slice(0,10)===row.date).reduce((sum:number,p:any)=>sum+Number(p.amount),0))*100)/100)||''}:{})})
        }}/></Field>}
        <Field label={early?'Досрочная сумма, ₽':'Сумма оплаты, ₽'}>
          <input required type="number" min="0.01" step="0.01" aria-describedby={early?amountHintId:undefined} value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/>
        </Field>
        {early&&<p id={amountHintId} className="credit-form-hint">
          Укажите только сумму сверх ежемесячного платежа. Если плановый платёж — 20 000 ₽, а дополнительно внесли 5 000 ₽, укажите 5 000 ₽.
        </p>}
        {early?<Field label="Что уменьшить"><select value={mode} onChange={e=>setForm({...form,recalculation_mode:e.target.value})}>
          <option value="TERM">Срок кредита</option><option value="PAYMENT">Ежемесячный платёж</option>
        </select></Field>:<Field label="Комментарий"><input maxLength={255} value={form.comment||''} onChange={e=>setForm({...form,comment:e.target.value})}/></Field>}
      </div>
      {early&&Boolean(transitionAvailable)&&<TransitionOption checked={interestOnly} onChange={checked=>setForm({...form,interest_only_next:checked})}/>}
      {preview?.included_in_bank&&<p role="status">Эта дата уже учтена в остатке по графику банка. Запись сохранится в истории.</p>}
      {preview?.principal!=null&&<p role="status">В основной долг {money(preview.principal)} · проценты {money(preview.interest)}</p>}
      {(error||previewError)&&<p role="alert">{error||previewError}</p>}
      <button className="button primary" disabled={busy}>{early&&!value.id?'Сохранить платёж':'Сохранить оплату'}</button>
      {value.id&&onDelete&&<button type="button" className="button secondary" disabled={busy} onClick={onDelete}>Удалить оплату</button>}
    </form>
  </Modal>
}
function BankEditor({credit,onClose,onSaved}:{credit:any;onClose:()=>void;onSaved:()=>Promise<void>}){
  const graph=credit.bank_schedule
  const [basis,setBasis]=useState<'BANK'|'ORIGINAL'>(graph?.basis==='ORIGINAL'?'ORIGINAL':'BANK')
  const [asOf,setAsOf]=useState(graph?.as_of||today()),[balance,setBalance]=useState(String(graph?.opening_balance||credit.principal)),[text,setText]=useState((graph?.rows||[]).map((r:Row)=>[r.date,r.payment,r.principal,r.interest,r.fees,r.balance].join(';')).join('\n'))
  const [rows,setRows]=useState<Row[]>([]),[verified,setVerified]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false),[pdfNotice,setPdfNotice]=useState(''),[pdfFile,setPdfFile]=useState<File|null>(null)
  const preview=()=>{try{setRows(parseBankRows(text));setError('')}catch(e){setRows([]);setError(errorText(e))}}
  const save=async(e:FormEvent)=>{e.preventDefault();setBusy(true);setError('');try{const parsed=parseBankRows(text);await request(`/credits/${credit.id}/bank-schedule`,'PUT',{as_of:asOf,opening_balance:Number(balance),...(basis==='ORIGINAL'?{basis}:{}),base_version:graph?.version||0,rows:parsed});await onSaved()}catch(e){setError(errorText(e))}finally{setBusy(false)}}
  return <Modal title="График банка" onClose={onClose} busy={busy}><form className="f-form" onSubmit={save}>
    <Field label="Какой график"><select value={basis} disabled={busy} onChange={e=>{
      const next=e.target.value as 'BANK'|'ORIGINAL'
      setBasis(next);setVerified(false)
      if(next==='ORIGINAL')setAsOf(credit.start_date.slice(0,10))
    }}><option value="BANK">Актуальный после досрочек</option><option value="ORIGINAL">Исходный на дату выдачи</option></select></Field>
    <CreditPdfUpload original={basis==='ORIGINAL'} creditId={credit.id} incomingFile={pdfFile} disabled={busy} onBusy={setBusy} onImported={(imported,opening,boundary)=>{setText(imported.map(r=>[r.date,r.payment,r.principal,r.interest,r.fees,r.balance].join(';')).join('\n'));setRows(imported);setBalance(String(opening));setAsOf(basis==='ORIGINAL'?credit.start_date.slice(0,10):boundary||'');setVerified(false);setError('');setPdfNotice(basis==='ORIGINAL'?'Перенесены все платежи исходного графика. Прогноз учтёт досрочки из истории.':boundary?'Перенесены будущие платежи. Дата и остаток взяты после последней прошедшей строки графика. Сверьте их с банком.':'Укажите дату исходного остатка из PDF и сверьте основной долг перед сохранением.')}}/>{pdfNotice&&<p className="credit-pdf-note" role="status">{pdfNotice}</p>}<div className="f-form-fields"><div className="f-form-pair"><Field label="Дата остатка"><input required type="date" min={credit.start_date?.slice(0,10)} max={today()} value={asOf} onChange={e=>setAsOf(e.target.value)}/></Field><Field label="Основной долг, ₽"><input required type="number" min="0.01" step="0.01" value={balance} onChange={e=>setBalance(e.target.value)}/></Field></div><Help label="Как заполнить график" text="Остаток — основной долг на начало первого интервала, без будущих процентов. Затем все будущие платежи до нулевого остатка. Шесть столбцов: дата; платёж; основной долг; проценты; услуги; остаток после платежа. Без заголовка. Дата ДД.ММ.ГГГГ или ГГГГ-ММ-ДД. Услуг нет — 0. Неполный график можно сохранить, но расчёт будет недоступен."/><CreditFilePicker label="Загрузить CSV" accept=".pdf,.csv,.tsv,.txt,application/pdf,text/csv" disabled={busy} onFile={async file=>{
    if(file.type==='application/pdf'||file.name.toLowerCase().endsWith('.pdf')||(await file.slice(0,5).text())==='%PDF-'){setPdfFile(file);return}
    if(file.size>1024*1024){setError('Выберите файл до 1 МБ.');return}
    setText(await file.text());setRows([]);setVerified(false)
  }}/><Field label="Дата; платёж; долг; проценты; услуги; остаток"><textarea rows={6} required placeholder="2026-11-22;11000;10000;1000;0;90000" value={text} onChange={e=>{setText(e.target.value);setRows([]);setVerified(false)}}/></Field></div><button className="button secondary" type="button" onClick={preview}>Проверить строки</button>{rows.length>0&&<GraphTable rows={rows}/>}<label className="credit-check"><input type="checkbox" required checked={verified} onChange={e=>setVerified(e.target.checked)}/>Сверено с актуальным графиком банка</label>{error&&<p role="alert">{error}</p>}<button className="button primary" disabled={busy}>Сохранить график</button></form></Modal>
}
function plural(n:number,one:string,few:string,many:string){const v=Math.abs(n)%100;return v>10&&v<20?many:v%10===1?one:v%10>=2&&v%10<=4?few:many}
function ForecastOutcome({result,label}:{result:any;label?:string}){
  const months=Number(result.term_reduction_months||0),days=Number(result.term_reduction_days||0),term=result.recalculation_mode==='TERM'
  const duration=[months?`${months} ${plural(months,'месяц','месяца','месяцев')}`:'',days?`${days} ${plural(days,'день','дня','дней')}`:''].filter(Boolean).join(' ')
  const sameDate=result.last_payment_date===result.original_last_payment_date
  return <section className="credit-forecast-outcome" aria-label={label||'Результат расчёта'}>
    {label&&<h4>{label}</h4>}
    <div className="credit-impact">{term?<><small>{duration?'Погасите кредит раньше на':'Дата погашения'}</small><strong>{duration||'Не изменится'}</strong></>:<><small>{Number(result.payment_reduction)>0?'Ближайший платёж уменьшится на':'Ближайший платёж'}</small><strong>{Number(result.payment_reduction)>0?money(result.payment_reduction):'Не изменится'}</strong></>}</div>
    <div className="credit-impact-compare"><span>{term?'Дата погашения':'Ближайший платёж'}</span><div><small>Было</small><b>{term?date(result.original_last_payment_date):money(result.payment_before)}</b></div><div><small>Станет</small><b>{term?date(result.last_payment_date):money(result.payment_after)}</b></div></div>
    {term&&sameDate&&Number(result.final_payment_reduction)>0&&<div className="credit-last-payment"><b>Последний платёж меньше на {money(result.final_payment_reduction)}</b><span>{money(result.final_payment_before)} → {money(result.final_payment_after)}</span></div>}
    {term&&result.remaining_payments_before!=null&&<div className="f-row"><span>Осталось платежей</span><b>{result.remaining_payments_before} → {result.remaining_payments_after}</b></div>}
    {!term&&<div className="f-row"><span>Погашение кредита</span><b>{date(result.last_payment_date)}</b></div>}
    {result.prepayment&&<p>В основной долг {money(result.prepayment.principal)} · проценты {money(result.prepayment.interest)}</p>}
    <div className="credit-savings"><span>Сэкономите на процентах</span><b>{money(result.interest_saved)}</b></div>
    <details><summary>График после досрочной оплаты</summary><GraphTable rows={result.rows||[]}/></details>
    <details><summary>Что учтено в расчёте</summary>{result.assumptions?.map((a:string)=><p key={a}>{a}</p>)}<p>Основной долг {money(result.prepayment?.principal)} · проценты {money(result.prepayment?.interest)}</p></details>
  </section>
}
function Forecast({credit,bankNeedsUpdate,graphAction,onOpenBank,onClose}:{
  credit:any;bankNeedsUpdate:boolean;graphAction:string;onOpenBank?:()=>void;onClose:()=>void
}){
  const resultRef=useRef<HTMLDivElement>(null)
  const [paidOn,setPaidOn]=useState(today()),[amount,setAmount]=useState(''),[mode,setMode]=useState('TERM'),[result,setResult]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [interestOnly,setInterestOnly]=useState(false)
  const transitionAvailable=canHaveTransition(credit,mode,paidOn)
  const available=(credit.bank_schedule?.complete||(!credit.bank_schedule&&credit.type==='INSTALLMENT'))&&!bankNeedsUpdate
  useEffect(()=>{
    if(!result)return
    const impact=resultRef.current?.querySelector('.credit-impact')
    const dialog=impact?.closest('dialog')
    if(!impact||!dialog)return
    const content=impact.getBoundingClientRect(), viewport=dialog.getBoundingClientRect()
    if(content.bottom>viewport.bottom||content.top<viewport.top){
      dialog.scrollTop+=content.top-viewport.top-14
    }
  },[result])
  const calculate=async(e:FormEvent)=>{e.preventDefault();if(busy)return;setBusy(true);setError('');setResult(null);try{setResult((await request(`/credits/${credit.id}/forecast`,'POST',{paid_on:paidOn,amount:Number(amount),recalculation_mode:mode,...(transitionAvailable&&interestOnly?{interest_only_next:true}:{})})).data)}catch(e){setError(errorText(e))}finally{setBusy(false)}}
  return <Modal title="Расчёт досрочного погашения" onClose={onClose} busy={busy}>
    {!available&&<p role="status">{bankNeedsUpdate
      ? 'Условия кредита изменились. Для расчёта нужен актуальный график банка.'
      : 'Для расчёта нужен полный график банка. В последней строке остаток долга должен быть равен нулю.'}
      {!onOpenBank&&' Загрузить график может администратор семьи.'}
    </p>}
    {onOpenBank&&<button type="button" className="button secondary" disabled={busy} onClick={onOpenBank}>{graphAction}</button>}
    {available&&<form className="f-form" onSubmit={calculate} onChange={()=>setResult(null)}>
      <div className="f-form-fields"><div className="f-form-pair"><Field label="Дата досрочной оплаты"><input required type="date" min={today()} value={paidOn} onChange={e=>setPaidOn(e.target.value)}/></Field><Field label="Дополнительная сумма, ₽"><input aria-label="Досрочная сумма, ₽" required type="number" min="0.01" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)}/></Field></div>
        <Field label="Что уменьшить"><select aria-label="Что уменьшить" value={mode} onChange={e=>setMode(e.target.value)}><option value="TERM">Срок кредита</option><option value="PAYMENT">Ежемесячный платёж</option></select></Field>

      </div>
      {Boolean(transitionAvailable)&&<TransitionOption checked={interestOnly} onChange={setInterestOnly}/>}
      <Help label="Как работает расчёт" text="Введите сумму сверх обычного платежа. Калькулятор берёт долг и проценты из загруженного графика банка; прошлые оплаты уже учтены. Обычные платежи предполагаются внесёнными вовремя. В день ежемесячного платежа вся досрочная сумма уменьшает долг. Между платежами из неё сначала вычитаются начисленные проценты."/>
      {error&&<p role="alert">{error}</p>}<button className="button primary" disabled={busy}>{busy?'Рассчитываем…':'Рассчитать'}</button>
    </form>}
    {result&&<div ref={resultRef} className="credit-result" role="status"><div className="f-head"><h3>Предварительный расчёт</h3><Help label="Насколько точен результат" text={result.basis==='INSTALLMENT'?'Прогноз по беспроцентной рассрочке. Досрочная сумма уменьшает основной долг.':result.basis==='ORIGINAL_SCHEDULE'?'Прогноз по исходному графику с учётом досрочных платежей из истории. Точные суммы и даты подтвердит банк.':`Расчёт по банковскому графику${result.bank_snapshot_date?' на '+date(result.bank_snapshot_date):''}. Точные суммы и даты после досрочной оплаты подтвердит банк.`}/></div>
      <ForecastOutcome result={result}/>
    </div>}
  </Modal>
}
