import { CreditFromPdf } from './CreditPdfUpload'
import { useRealtimeRefresh } from './lib/realtime'
import { familyHeaders } from './lib/browserAuth'
import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ReactNode, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import './finance.css'
import CashbackScreen from './CashbackScreen'
import PersonalFinanceScreen, {SavingsFamilyHistory} from './PersonalFinanceScreen'
import CreditTools, {CreditActionIcon} from './CreditTools'

type Kind = 'EXPENSE' | 'INCOME'
type Tab = 'overview' | 'income' | 'categories' | 'receipts' | 'credits' | 'budget' | 'cashback'
type Category = { id:string; name:string; transaction_type:Kind; icon?:string; color?:string }
type Item = { name:string; qty:number; price:number; category:string; category_id?:string; needs_review?:boolean; category_needs_review?:boolean; excluded_duplicate?:boolean }
const money = (value:unknown) => `${Number(value || 0).toLocaleString('ru-RU', { maximumFractionDigits:2 })} ₽`
const today = () => new Date().toLocaleDateString('sv-SE')
const dateLabel = (value:string) => value ? new Date(value.slice(0,10)+'T12:00:00').toLocaleDateString('ru-RU') : '—'
const authorName = (creator?:{first_name?:string;last_name?:string;username?:string}|null) => [creator?.first_name,creator?.last_name].filter(Boolean).join(' ').trim() || (creator?.username?'@'+creator.username:'Не указан')
const tabs: [Tab,string][] = [['overview','Обзор'],['income','Доходы'],['categories','Категории'],['receipts','Чеки'],['credits','Кредиты'],['budget','Бюджет'],['cashback','Кешбэк']]
const inPeriod = (date:string,period:string) => {
  if(period==='all')return true
  const d=new Date(date.slice(0,10)+'T12:00:00'),n=new Date(),start=new Date(n.getFullYear(),period==='year'?0:n.getMonth()-(period==='3m'?2:period==='6m'?5:0),1)
  return d>=start&&d<=new Date(n.getFullYear(),n.getMonth()+1,0,23,59,59)
}
const errorText = (error:unknown) => error instanceof Error ? error.message : 'Не удалось выполнить действие. Попробуйте ещё раз.'
export async function request(path:string, method='GET', body?:unknown) {
  const headers = familyHeaders(method)
  let response:Response
  try { response = await fetch('/api/v1'+path, { method, headers, credentials:'same-origin', body:body===undefined?undefined:JSON.stringify(body) }) }
  catch { throw new Error('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.') }
  const json = await response.json().catch(()=>null)
  if (!response.ok) {
    if (response.status===401) throw new Error('Сессия завершена. Войди снова.')
    if (response.status===403) throw new Error(json?.code==='SECTION_HIDDEN'?'Администратор ограничил доступ к этому разделу.':'Для этого действия нужны права администратора семьи.')
    if (response.status===413) throw new Error('Фото слишком большое. Выберите изображение меньшего размера.')
    if (response.status===429) throw new Error('Слишком много запросов. Подождите минуту и попробуйте ещё раз.')
    if (response.status>=500) throw new Error('Сервер временно недоступен. Попробуйте ещё раз позже.')
    const message = Object.values(json?.errors || {}).flat()[0] || json?.message
    if (typeof message==='string' && /[а-яё]/i.test(message) && !/SQLSTATE|Exception|<|>/.test(message)) throw new Error(message)
    if (response.status===422) throw new Error('Проверьте обязательные поля, суммы и даты. Данные пока не сохранены.')
    if (response.status===409) throw new Error('Эта запись уже сохранена. Обновите список.')
    throw new Error('Не удалось выполнить действие. Попробуйте ещё раз.')
  }
  return json || { data:null }
}
export function Help({text,label='Подсказка'}:{text:string;label?:string}) {
  const [open,setOpen]=useState(false)
  const id=useId()
  const ref=useRef<HTMLSpanElement>(null)
  const [position,setPosition]=useState({left:0,width:240})
  useLayoutEffect(()=>{
    if(!open)return
    const place=()=>{
      const anchor=ref.current?.getBoundingClientRect()
      if(!anchor)return
      const width=Math.min(240,window.innerWidth-24)
      const left=Math.max(12,Math.min(anchor.left+anchor.width/2-width/2,window.innerWidth-width-12))
      setPosition({left:left-anchor.left,width})
    }
    place();window.addEventListener('resize',place)
    return()=>window.removeEventListener('resize',place)
  },[open])
  useEffect(()=>{
    if(!open)return
    const outside=(e:PointerEvent)=>{if(!ref.current?.contains(e.target as Node))setOpen(false)}
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')setOpen(false)}
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape)
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)}
  },[open])
  return <span className="f-help" ref={ref}><button type="button" className="f-help-button" aria-label={label} aria-expanded={open} aria-describedby={open?id:undefined} onClick={()=>setOpen(v=>!v)}>?</button>{open&&<span id={id} role="tooltip" className="f-tooltip" style={position}>{text}</span>}</span>
}
function ActionSymbol({title}:{title:string}) {
  const kind=title.startsWith('Удалить')?'delete':title.startsWith('Категория')?'category':title.includes('доход')?'income':title.includes('расход')?'expense':title.includes('кредит')?'credit':title.includes('бюджет')?'budget':title.includes('покупку')?'shopping':(title.includes('событие')||title.includes('встреча'))?'calendar':title.includes('напоминание')?'reminder':'receipt'
  const paths:Record<string,string>={calendar:'M4 5h14v14H4V5Z M8 3v4 M14 3v4 M4 9h14 M8 12h2 M12 15h2',reminder:'M5 15h12l-2-3V8a4 4 0 0 0-8 0v4l-2 3Z M9 18h4',shopping:'M4 7h14v12H4V7Z M8 7V5a3 3 0 0 1 6 0v2',income:'M16 5 6 15 M6 6v9h9',expense:'M5 16 15 6 M6 6h9v9',category:'M3 4h7l8 8-6 6-9-9V4Z M7 7h.01',credit:'M3 5h16v12H3V5Z M3 9h16 M6 13h4',budget:'M3 6h15v12H3V6Z M3 6V4h12 M14 10h6v5h-6v-5Z',receipt:'M5 3h12v16l-3-2-3 2-3-2-3 2V3Z M8 7h6 M8 11h6',delete:'M4 6h14 M8 6V3h6v3 M6 6l1 13h8l1-13 M10 9v7 M13 9v7'}
  return <span className={`f-action-symbol f-action-symbol-${kind}`} aria-hidden="true"><svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={paths[kind]}/></svg></span>
}
export function Modal({title,onClose,busy,focusFields=true,children}:{title:string;onClose:()=>void;busy?:boolean;focusFields?:boolean;children:ReactNode}) {
  const ref=useRef<HTMLDialogElement>(null), id=useId()
  useEffect(()=>{
    const d=ref.current!,previousFocus=document.activeElement as HTMLElement|null
    d.showModal()
    if(focusFields)d.querySelector<HTMLElement>('input:not([type=hidden]):not(:disabled),textarea:not(:disabled),select:not(:disabled)')?.focus({preventScroll:true})
    return()=>{d.close();window.requestAnimationFrame(()=>{if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true})})}
  },[])
  useLayoutEffect(() => {
    const dialog = ref.current
    const viewport = window.visualViewport
    if (!dialog || !viewport) return

    const resizeDialog = () => {
      // The iOS keyboard shrinks the visual viewport while the fixed sheet
      // is still positioned relative to the layout viewport.
      const layoutHeight = document.documentElement.clientHeight
      const bottom = Math.max(0, layoutHeight - viewport.offsetTop - viewport.height)
      const obscured = viewport.scale === 1 && layoutHeight - viewport.height > 1
      dialog.style.bottom = obscured ? `${bottom}px` : ''
      dialog.style.maxHeight = obscured ? `${Math.max(0, viewport.height - 12)}px` : ''

      const field = document.activeElement
      if (!obscured || !dialog.open || !(field instanceof HTMLElement) || !dialog.contains(field) ||
          !field.matches('textarea, input:not([type=checkbox]):not([type=radio]):not([type=file])')) return

      const sheet = dialog.getBoundingClientRect()
      const bounds = field.getBoundingClientRect()
      const visibleTop = Math.max(sheet.top, viewport.offsetTop) + 8
      const visibleBottom = Math.min(sheet.bottom, viewport.offsetTop + viewport.height) - 8
      // Scroll the sheet itself without moving the screen behind it.
      if (bounds.top < visibleTop || bounds.height > visibleBottom - visibleTop) {
        dialog.scrollTop += bounds.top - visibleTop
      } else if (bounds.bottom > visibleBottom) {
        dialog.scrollTop += bounds.bottom - visibleBottom
      }
    }

    resizeDialog()
    viewport.addEventListener('resize', resizeDialog)
    viewport.addEventListener('scroll', resizeDialog)
    dialog.addEventListener('focusin', resizeDialog)
    return () => {
      viewport.removeEventListener('resize', resizeDialog)
      viewport.removeEventListener('scroll', resizeDialog)
      dialog.removeEventListener('focusin', resizeDialog)
    }
  }, [])
  return <dialog className="finance-dialog" ref={ref} aria-label={title} onCancel={e=>{e.preventDefault();e.stopPropagation();if(!busy)onClose()}} onClick={e=>{if(e.target===e.currentTarget&&!busy)onClose()}}><section><div className="f-head"><div className="f-dialog-identity"><ActionSymbol title={title}/><h2 id={id}>{title}</h2></div><button type="button" className="f-icon" onClick={onClose} disabled={busy} aria-label="Закрыть">×</button></div>{children}</section></dialog>
}
function Message({text,error=false}:{text:string;error?:boolean}) { return text?<div className={error?'f-message f-error':'f-message'} role={error?'alert':'status'}>{text}</div>:null }
function Empty({children}:{children:ReactNode}) { return <p className="f-empty">{children}</p> }
function Head({title,children}:{title:string;children?:ReactNode}) {return <div className="f-head"><h3>{title}</h3>{children}</div>}
export function Field({label,children}:{label:string;children:ReactNode}) {return <label className="f-field"><span>{label}</span>{children}</label>}

function CategorySelect({categories,type='EXPENSE',admin,value,onSelect,onCreated,required,disabled,label,receiptItem}:{categories:Category[];type?:Kind;admin:boolean;value:string;onSelect:(category:Category)=>void;onCreated:(category:Category)=>void;required?:boolean;disabled?:boolean;label?:string;receiptItem?:string}) {
  const [creating,setCreating]=useState(false),[name,setName]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false)
  const create=async(e:FormEvent)=>{
    // A portal keeps this form outside the transaction/budget form in the DOM;
    // stop React event propagation too so creating a category never submits its parent.
    e.preventDefault();e.stopPropagation();if(saving)return
    if(!name.trim()){setError('Введите название категории.');return}
    setSaving(true);setError('')
    try{const j=await request('/finance/categories','POST',{name:name.trim(),transaction_type:type});onCreated(j.data);onSelect(j.data);setCreating(false);setPicking(false)}catch(e){setError(errorText(e))}finally{setSaving(false)}
  }
  const [picking,setPicking]=useState(false),[search,setSearch]=useState('')
  const startCreating=(initialName='')=>{setName(initialName);setError('');setCreating(true)}
  const close=()=>{setCreating(false);setPicking(false)}
  const categoryTitle=type==='INCOME'?'Категория дохода':'Категория расхода'
  const creationForm=<form className="f-form" onSubmit={create}><div className="f-form-fields"><Field label="Название"><input required maxLength={80} placeholder="Введите название" value={name} onChange={e=>setName(e.target.value)} autoFocus/></Field></div><Message text={error} error/><button className="button primary" disabled={saving||!name.trim()}>{saving?'Сохраняем…':'Создать категорию'}</button></form>

  if(receiptItem!==undefined){
    const normalize=(text:string)=>text.toLocaleLowerCase('ru').replaceAll('ё','е')
    const terms=normalize(search).match(/[\p{L}\p{N}]+/gu)||[]
    const matches=categories.filter(category=>{
      const words=normalize(category.name).match(/[\p{L}\p{N}]+/gu)||[]
      return terms.every(term=>words.some(word=>word.startsWith(term)))
    })
    return <>
      <button type="button" className="f-receipt-category-button" aria-label={label||'Категория'} aria-haspopup="dialog" aria-expanded={picking||creating} disabled={disabled} onClick={e=>{
        e.currentTarget.focus({preventScroll:true})
        setSearch('');setPicking(true)
      }}>{categories.find(c=>c.id===value)?.name||'Выберите категорию'}</button>
      {(picking||creating)&&createPortal(
        <Modal focusFields={creating} title={creating?categoryTitle:'Категория позиции'} onClose={close} busy={saving}>
          {creating?creationForm:<div className="f-receipt-category-picker">
            <p>{receiptItem||'Без названия'}</p>
            <div className="f-receipt-category-search">
              <input type="search" aria-label="Найти категорию" placeholder="Найти категорию" value={search} onChange={e=>setSearch(e.target.value)} />
              {search&&<button type="button" className="f-icon" aria-label="Очистить поиск" onClick={()=>setSearch('')}>×</button>}
            </div>
            {matches.length===0&&<p role="status">Категории не найдены</p>}
            {matches.map(category=><button key={category.id} type="button" className="f-receipt-category-option" aria-pressed={category.id===value} onClick={()=>{onSelect(category);close()}}>
              {category.name}<span aria-hidden="true">{category.id===value?'✓':'›'}</span>
            </button>)}
            {admin&&(!search.trim()||matches.length===0)&&<button type="button" className="button secondary" onClick={()=>startCreating(search.trim().slice(0,80))}>Создать категорию</button>}
          </div>}
        </Modal>,document.body)}
    </>
  }

  return <><select aria-label={label||'Категория'} required={required} disabled={disabled} value={value} onChange={e=>{if(e.target.value==='__new__'){startCreating()}else{const c=categories.find(c=>c.id===e.target.value);if(c)onSelect(c)}}}>{admin&&<option value="__new__">＋ Добавить новую категорию</option>}<option value="" disabled>Выберите категорию</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>
    {creating&&createPortal(<Modal title={categoryTitle} onClose={close} busy={saving}>{creationForm}</Modal>,document.body)}
  </>
}

export default function FinanceScreen({initialExpense=false,onInitialExpenseConsumed,initialTab='overview',initialReceiptFile,onReceiptConsumed,initialCashbackFiles,onCashbackConsumed}:{initialExpense?:boolean;onInitialExpenseConsumed?:()=>void;initialTab?:Tab;initialReceiptFile?:File|null;onReceiptConsumed?:()=>void;initialCashbackFiles?:File[]|null;onCashbackConsumed?:()=>void}) {
  const [tab,setTab]=useState<Tab>(initialTab), [kind,setKind]=useState<Kind>('EXPENSE')
  const [period,setPeriod]=useState('month'), [categories,setCategories]=useState<Category[]>([])
  const [incomePeriod,setIncomePeriod]=useState('all'),[incomeLimit,setIncomeLimit]=useState(20)
  const [analytics,setAnalytics]=useState<any>(null), [transactions,setTransactions]=useState<any[]>([])
  const [admin,setAdmin]=useState(false), [scope,setScope]=useState<'family'|'personal'>('family')
  const [error,setError]=useState(''), [notice,setNotice]=useState(''), [loading,setLoading]=useState(true)
  const [tx,setTx]=useState<null|{type:Kind;category?:string}>(null), [addingCategory,setAddingCategory]=useState(false)
  const [editingCategory,setEditingCategory]=useState<Category|null>(null)
  const [deletingCategory,setDeletingCategory]=useState<Category|null>(null)
  const [categoryName,setCategoryName]=useState(''), [categoryError,setCategoryError]=useState(''), [saving,setSaving]=useState(false)
  const [search,setSearch]=useState(''), [selected,setSelected]=useState<string|null>(null)
  const refresh=async()=>{
    setLoading(true);setError('')
    const now=new Date()
    try {
      const [c,a,t,m]=await Promise.all([request('/finance/categories'),request(`/finance/analytics?period=${period}&year=${now.getFullYear()}&month=${now.getMonth()+1}`),request('/finances'),request('/me')])
      setCategories(c.data||[]);setAnalytics(a.data);setTransactions(t.data||[]);setAdmin(m.data?.family?.role==='ADMIN')
    } catch(e) {setError(errorText(e))} finally {setLoading(false)}
  }
  useRealtimeRefresh('finance',refresh,loading||!!tx||addingCategory||saving)
  useEffect(()=>{void refresh()},[period])
  useEffect(()=>{if(initialExpense&&!loading&&!error){setTx({type:'EXPENSE'});onInitialExpenseConsumed?.()}},[initialExpense,loading,error])
  useEffect(()=>{if(!notice)return;const t=setTimeout(()=>setNotice(''),7000);return()=>clearTimeout(t)},[notice])
  const done=(text:string)=>{setNotice(text);void refresh()}
  const rememberCategory=(category:Category)=>{
    setCategories(rows=>[...rows.filter(c=>c.id!==category.id),category])
    void request('/finance/categories').then(({data})=>setCategories(data)).catch(()=>{})
  }
  const categoryGroup=categories.filter(c=>(c.transaction_type||'EXPENSE')===kind)
  const rows=categoryGroup.filter(c=>c.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const ranked:any[]=analytics?.ranked||[]
  const income=Number(analytics?.total_income)||0, expense=Number(analytics?.total_expense)||0
  const incomeRows=transactions.filter(t=>t.type==='INCOME'&&inPeriod(t.occurred_on,incomePeriod))
  const closeCategoryForm=()=>{
    setAddingCategory(false)
    setEditingCategory(null)
  }
  const saveCategory=async(e:FormEvent)=>{
    e.preventDefault()
    if(saving||!categoryName.trim())return
    setSaving(true);setCategoryError('')
    try {
      const body={name:categoryName.trim(),transaction_type:kind}
      const {data}=editingCategory
        ? await request('/finance/categories/'+editingCategory.id,'PATCH',body)
        : await request('/finance/categories','POST',body)
      closeCategoryForm()
      if(editingCategory){
        if(selected===editingCategory.name)setSelected(data.name)
        done('Название категории сохранено.')
      }else{
        done('Категория «'+data.name+'» добавлена.')
      }
    }catch(err){setCategoryError(errorText(err))}finally{setSaving(false)}
  }
  const deleteCategory=async()=>{
    if(saving||!deletingCategory)return
    setSaving(true);setCategoryError('')
    try{
      await request('/finance/categories/'+deletingCategory.id,'DELETE')
      setCategories(list=>list.filter(c=>c.id!==deletingCategory.id))
      setDeletingCategory(null)
      done('Категория «'+deletingCategory.name+'» удалена из списка.')
    }catch(err){setCategoryError(errorText(err))}finally{setSaving(false)}
  }
  const moveCategory=async(index:number,direction:-1|1)=>{
    if(saving||search.trim())return
    const target=index+direction
    if(target<0||target>=categoryGroup.length)return
    const previousIds=categoryGroup.map(c=>c.id)
    const ids=[...previousIds]
    ids.splice(target,0,...ids.splice(index,1))
    setSaving(true);setError('');setNotice('')
    try{
      const {data}=await request('/finance/categories/order','PATCH',{transaction_type:kind,category_ids:ids,previous_ids:previousIds})
      setCategories(list=>[...list.filter(c=>(c.transaction_type||'EXPENSE')!==kind),...data])
      setNotice('Порядок категорий сохранён.')
    }catch(err){setError(errorText(err))}finally{setSaving(false)}
  }
  const periodControl=<div className="f-segment" aria-label="Период">{[['month','Месяц'],['3m','3 мес.'],['6m','6 мес.'],['year','Год']].map(([value,label])=><button key={value} aria-pressed={period===value} onClick={()=>{setPeriod(value);setSelected(null)}}>{label}</button>)}</div>
  return <div className="finance-page">
    <div className="section-title"><h2>Финансы</h2><button className="f-icon" aria-label="Обновить финансы" disabled={loading||saving} onClick={()=>void refresh()}>↻</button></div>
    <div className="f-segment" aria-label="Область финансов"><button aria-pressed={scope==='family'} onClick={()=>setScope('family')}>Семейные</button><button aria-pressed={scope==='personal'} onClick={()=>setScope('personal')}>Мои</button></div>
    {scope==='family'&&<div className="f-tabs" role="tablist" aria-label="Разделы финансов">{tabs.map(([key,label])=><button role="tab" id={`finance-tab-${key}`} aria-selected={tab===key} aria-controls={`finance-panel-${key}`} key={key} onClick={()=>{setTab(key);setError('');setNotice('')}}>{label}</button>)}</div>}
    <Message text={error} error/><Message text={notice}/>
    {loading&&!analytics&&<p className="f-loading" role="status">Обновляем данные…</p>}
    {scope==='personal'&&<PersonalFinanceScreen categories={categories} admin={admin} onCategoryCreated={rememberCategory} onChanged={()=>void refresh()}/> }
    {scope==='family'&&<div role="tabpanel" id={`finance-panel-${tab}`} aria-labelledby={`finance-tab-${tab}`} className="f-stack">
    {(tab==='overview'||tab==='budget')&&<section className="card f-current-cash"><h3>Доступно на общие расходы</h3><strong className="f-savings-total">{analytics?.available_cash!=null?money(analytics.available_cash):'—'}</strong><p className="muted">По внесённым операциям за всё время, без денег в копилках. Будущие платежи ещё не вычтены.</p></section>}
    {tab==='overview'&&<>
      {periodControl}
      <div className="f-metrics"><div><small>Доходы</small><strong className="f-positive">{money(income)}</strong></div><div><small>Расходы</small><strong>{money(expense)}</strong></div><div><small>Разница за период</small><strong className={income<expense?'danger':'f-positive'}>{money(income-expense)}</strong></div></div>
      <div className="f-actions"><button className="button primary" onClick={()=>setTx({type:'EXPENSE'})}>＋ Расход</button><button className="button secondary" onClick={()=>setTx({type:'INCOME'})}>＋ Доход</button><Help label="Как добавить расход по чеку" text="Откройте вкладку «Чеки», загрузите фото и подтвердите позиции. Расходы появятся в обзоре автоматически."/></div>
      <section className="card"><Head title="Расходы по категориям"><Help text="Выберите категорию, чтобы посмотреть её операции. Все категории и создание новых — во вкладке «Категории»."/></Head>
        {ranked.length?<><div className="f-expense-total">{money(selected?ranked.find(c=>c.name===selected)?.amount:expense)}</div>{ranked.map(c=><button key={c.id} className="f-category-stat" aria-pressed={selected===c.name} onClick={()=>setSelected(v=>v===c.name?null:c.name)}><span><strong>{c.name}</strong><small>{expense?Math.round(c.amount/expense*100):0}%</small><b>{money(c.amount)}</b></span><span className="f-progress"><i style={{width:`${expense?Math.min(100,c.amount/expense*100):0}%`,background:c.color||'var(--primary)'}}/></span></button>)}</>:<Empty>Расходов за этот период пока нет.</Empty>}
      </section>
      <section className="card"><Head title="Динамика за 6 месяцев"><Help text="Каждая пара столбиков показывает доходы и расходы за месяц. Суммы рассчитываются по сохранённым операциям."/></Head><div className="f-trend">{(analytics?.trend||[]).map((m:any)=>{const max=Math.max(1,...(analytics?.trend||[]).flatMap((x:any)=>[Number(x.income),Number(x.expense)]));return <div key={m.month}><div className="f-trend-bars"><i title={`Доходы: ${money(m.income)}`} style={{height:`${Math.max(0,Number(m.income)/max*100)}%`}}/><i title={`Расходы: ${money(m.expense)}`} style={{height:`${Math.max(0,Number(m.expense)/max*100)}%`}}/></div><small>{m.label}</small><Help label={`Суммы за ${m.label}`} text={`Доходы: ${money(m.income)}. Расходы: ${money(m.expense)}.`}/></div>})}</div><div className="f-legend"><span>● Доходы</span><span>● Расходы</span></div></section>
      <section className="card"><Head title="Операции"><Help text="Показаны последние 20 операций выбранного периода. Добавить доход или расход можно кнопками над обзором."/></Head>{transactions.filter(t=>{
        return inPeriod(t.occurred_on,period)&&(!selected||t.type==='EXPENSE'&&t.category===selected)
      }).slice(0,20).map(t=><div className="f-row" key={t.id}><div className="f-copy"><strong>{t.category}</strong><small>{dateLabel(t.occurred_on)}{t.description?' · '+t.description:''} · Автор: {authorName(t.creator)}</small></div><b className={t.type==='INCOME'?'f-positive':''}>{t.type==='INCOME'?'+':'−'}{money(t.amount)}</b></div>)}{!transactions.length&&<Empty>Операций пока нет.</Empty>}</section>
    </>}
    {tab==='income'&&<section className="card">
      <Head title="История доходов"><button className="button secondary" onClick={()=>setTx({type:'INCOME'})}>＋ Доход</button></Head>
      <Field label="Период доходов"><select value={incomePeriod} onChange={e=>{setIncomePeriod(e.target.value);setIncomeLimit(20)}}>{[['all','За всё время'],['month','Этот месяц'],['3m','Последние 3 месяца'],['6m','Последние 6 месяцев'],['year','Этот год']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></Field>
      <div className="f-income-summary"><small>Всего за период · Записей: {incomeRows.length}</small><strong className="f-positive">{money(incomeRows.reduce((sum,t)=>sum+Number(t.amount),0))}</strong></div>
      {incomeRows.slice(0,incomeLimit).map(t=><div className="f-row" key={t.id}><div className="f-copy"><strong>{t.category}</strong><small>{dateLabel(t.occurred_on)} · Автор: {authorName(t.creator)}</small>{t.created_at&&<small>Добавлено: {new Date(t.created_at).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'})}</small>}{t.description&&<small>{t.description}</small>}</div><b className="f-positive">+{money(t.amount)}</b></div>)}
      {!incomeRows.length&&<Empty>Доходов за этот период пока нет.</Empty>}
      {incomeRows.length>incomeLimit&&<button className="button secondary" onClick={()=>setIncomeLimit(n=>n+20)}>Показать ещё</button>}
    </section>}
    {tab==='categories'&&<section className="card"><Head title="Категории"><Help text={admin?'Стрелки меняют порядок отдельно для доходов и расходов. Чтобы переместить категорию, очистите поиск.':'Категориями управляет администратор семьи.'}/></Head>
      <div className="f-segment"><button aria-pressed={kind==='EXPENSE'} onClick={()=>setKind('EXPENSE')}>Расходы</button><button aria-pressed={kind==='INCOME'} onClick={()=>setKind('INCOME')}>Доходы</button></div>
      <div className="f-search"><input aria-label="Поиск категории" placeholder="Поиск категории" value={search} onChange={e=>setSearch(e.target.value)}/>{admin&&<button className="button secondary" disabled={saving||loading} onClick={()=>{setCategoryName('');setCategoryError('');setAddingCategory(true)}}>＋ Категория</button>}</div>
      <div className="f-category-list">
        {rows.map((c,index)=><div className="f-row" key={c.id}>
          <span className="f-category-icon">{c.icon||'•'}</span>
          <strong className="f-copy">{c.name}</strong>
          {admin&&<div className="f-category-actions">
            <button type="button" className="f-icon" aria-label={`Выше: ${c.name}`} disabled={saving||loading||!!search.trim()||index===0} onClick={()=>void moveCategory(index,-1)}>↑</button>
            <button type="button" className="f-icon" aria-label={`Ниже: ${c.name}`} disabled={saving||loading||!!search.trim()||index===rows.length-1} onClick={()=>void moveCategory(index,1)}>↓</button>
            <button type="button" className="f-icon" aria-label={`Изменить: ${c.name}`} disabled={saving||loading} onClick={()=>{
              setCategoryName(c.name);setCategoryError('');setEditingCategory(c)
            }}>✎</button>
            <button type="button" className="f-icon danger" aria-label={`Удалить: ${c.name}`} disabled={saving||loading} onClick={()=>{
              setCategoryError('');setDeletingCategory(c)
            }}>×</button>
          </div>}
        </div>)}
      </div>
      {!rows.length&&<Empty>Категории не найдены.</Empty>}
    </section>}
    {tab==='receipts'&&<Receipts initialFile={initialReceiptFile} onConsumed={onReceiptConsumed} ready={!loading&&!error} categories={categories.filter(c=>c.transaction_type==='EXPENSE')} admin={admin} onCategoryCreated={rememberCategory} onSaved={done}/>}
    {tab==='cashback'&&<CashbackScreen initialFiles={initialCashbackFiles} onConsumed={onCashbackConsumed}/>}
    {tab==='credits'&&<Credits admin={admin}/>}
    {tab==='budget'&&<Budget categories={categories.filter(c=>c.transaction_type==='EXPENSE')} admin={admin} onCategoryCreated={rememberCategory} onSaved={done} periodControl={periodControl} income={income} expense={expense}/>}
    {tab==='overview'&&<SavingsFamilyHistory key={transactions.length+':'+analytics?.available_cash}/>}
    </div>}
    {tx&&<Transaction type={tx.type} categories={categories.filter(c=>c.transaction_type===tx.type)} admin={admin} onCategoryCreated={rememberCategory} onClose={()=>setTx(null)} onSaved={()=>{window.dispatchEvent(new Event('family-first-entry-saved'));setTx(null);done(tx.type==='INCOME'?'Доход сохранён.':'Расход сохранён.')}}/>}
    {(addingCategory||editingCategory)&&<Modal title={editingCategory?'Изменить категорию':kind==='INCOME'?'Категория дохода':'Категория расхода'} onClose={closeCategoryForm} busy={saving}>
      <form className="f-form" onSubmit={saveCategory}>
        <div className="f-form-fields"><Field label="Название"><input required maxLength={80} value={categoryName} onChange={e=>setCategoryName(e.target.value)} disabled={saving}/></Field></div>
        <Message text={categoryError} error/>
        <button className="button primary" disabled={saving||!categoryName.trim()}>{saving?'Сохраняем…':editingCategory?'Сохранить название':'Создать категорию'}</button>
      </form>
    </Modal>}
    {deletingCategory&&<Modal title="Удалить категорию?" onClose={()=>setDeletingCategory(null)} busy={saving}>
      <div className="f-form">
        <p>«{deletingCategory.name}» исчезнет из списков выбора. Существующие операции и лимиты сохранятся.</p>
        <Message text={categoryError} error/>
        <div className="f-actions">
          <button type="button" className="button secondary" disabled={saving} onClick={()=>setDeletingCategory(null)}>Отмена</button>
          <button type="button" className="button primary f-danger-button" disabled={saving} onClick={()=>void deleteCategory()}>{saving?'Удаляем…':'Удалить категорию'}</button>
        </div>
      </div>
    </Modal>}
  </div>
}
export function Transaction({type,categories,admin,onCategoryCreated,onClose,onSaved,existing}:{type:Kind;categories:Category[];admin:boolean;onCategoryCreated:(c:Category)=>void;onClose:()=>void;onSaved:()=>void;existing?:any}) {
  const archivedCategory=existing?.category_id&&!categories.some(c=>c.id===existing.category_id)
    ? {id:String(existing.category_id),name:String(existing.category),transaction_type:type}
    : null
  const options=archivedCategory?[...categories,archivedCategory]:categories
  const [amount,setAmount]=useState(existing?String(existing.amount):''),[category,setCategory]=useState(existing?.category_id||categories.find(c=>c.name===existing?.category)?.id||''),[date,setDate]=useState(existing?.occurred_on?.slice(0,10)||today()),[description,setDescription]=useState(existing?.description||''),[error,setError]=useState(''),[saving,setSaving]=useState(false)
  const [pots,setPots]=useState<any[]>([]),[pot,setPot]=useState(''),[reserve,setReserve]=useState(''),[potError,setPotError]=useState('')
  const requestKey=useRef(crypto.randomUUID()),lastBody=useRef('')
  useEffect(()=>{if(type==='INCOME'&&!existing){let active=true;request('/finance/personal').then(j=>{if(active)setPots((j.data?.pots||[]).filter((p:any)=>!p.archived_at))}).catch(()=>{if(active)setPotError('Не удалось загрузить копилки. Можно сохранить доход и отложить деньги позже.')});return()=>{active=false}}},[type])
  const submit=async(e:FormEvent)=>{e.preventDefault();if(saving)return;setSaving(true);setError('');try{
    const c=options.find(c=>c.id===category);if(!c)throw new Error('Выберите категорию.')
    const body={type,amount:Number(amount),category:c.name,category_id:c.id,occurred_on:date,description,...(pot?{savings_pot_id:pot,savings_amount:Number(reserve)}:{})}
    const text=JSON.stringify(body);if(lastBody.current&&lastBody.current!==text)requestKey.current=crypto.randomUUID();lastBody.current=text
    await request(existing?`/finances/${existing.id}`:'/finances',existing?'PATCH':'POST',{...body,...(!existing?{request_key:requestKey.current}:{})});onSaved()
  }catch(e){setError(errorText(e))}finally{setSaving(false)}}
  return <Modal title={existing?'Редактировать доход':type==='INCOME'?'Новый доход':'Новый расход'} onClose={onClose} busy={saving}><form className="f-form" onSubmit={submit}><div className="f-form-fields"><Field label="Сумма, ₽"><input type="number" inputMode="decimal" required min="0.01" max="9999999999.99" step="0.01" placeholder="0" value={amount} onChange={e=>setAmount(e.target.value)} autoFocus/></Field><Field label="Категория"><CategorySelect categories={options} type={type} admin={admin} value={category} onSelect={c=>setCategory(c.id)} onCreated={onCategoryCreated} required disabled={saving}/></Field><div className="f-form-pair"><Field label={type==='INCOME'?'Дата дохода':'Дата расхода'}><input type="date" required value={date} onChange={e=>setDate(e.target.value)}/>{type==='INCOME'&&<small className="muted">Можно указать прошедшую дату. Дата внесения сохранится отдельно.</small>}</Field><Field label="Заметка"><input maxLength={255} placeholder="Необязательно" value={description} onChange={e=>setDescription(e.target.value)}/></Field></div>
    {type==='INCOME'&&!existing&&pots.length>0&&<><Field label="Отложить в копилку"><select value={pot} onChange={e=>setPot(e.target.value)}><option value="">Весь доход — в бюджет</option>{pots.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>{pot&&<Field label="Отложить, ₽"><input type="number" inputMode="decimal" min="0.01" max={Number(amount)||0} step="0.01" required value={reserve} onChange={e=>setReserve(e.target.value)}/></Field>}</>}
    </div>{pot&&<p className="muted">Из этого дохода семье останется {money(Math.max(0,Number(amount)-Number(reserve)))}.</p>}{existing&&<p className="muted">Изменение дохода пересчитает доступную семье сумму. Ранее сделанные переводы в копилки сохранятся — их можно вернуть отдельно.</p>}{potError&&<p role="status">{potError}</p>}<Message text={error} error/><button className="button primary" disabled={saving}>{saving?'Сохраняем…':type==='INCOME'?'Сохранить доход':'Сохранить расход'}</button></form></Modal>
}

async function preparePhoto(file:File):Promise<string> {
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Выберите фото в формате JPEG, PNG или WebP.')
  if(file.size>20*1024*1024)throw new Error('Фото слишком большое. Выберите изображение размером до 20 МБ.')
  const original=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('Не удалось прочитать фото. Выберите другое изображение.'));reader.readAsDataURL(file)})
  const image=await createImageBitmap(file)
  try {if(file.size<=8*1024*1024&&Math.max(image.width,image.height)<=3200)return original;const ratio=Math.min(1,3200/Math.max(image.width,image.height));const canvas=document.createElement('canvas');canvas.width=Math.round(image.width*ratio);canvas.height=Math.round(image.height*ratio);canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);return canvas.toDataURL('image/jpeg',0.9)}finally{image.close()}
}
function Receipts({categories,admin,onCategoryCreated,onSaved,initialFile,onConsumed,ready}:{categories:Category[];admin:boolean;onCategoryCreated:(c:Category)=>void;onSaved:(text:string)=>void;initialFile?:File|null;onConsumed?:()=>void;ready:boolean}) {
  const consumedFile=useRef<File|null>(null)
  const receiptStart = useRef<HTMLElement>(null)
  const [openedFromHistory, setOpenedFromHistory] = useState(false)
  const [visibleReceiptCount, setVisibleReceiptCount] = useState(30)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historySort, setHistorySort] = useState<'purchase' | 'added'>('purchase')
  const [historyOrder, setHistoryOrder] = useState<Record<'purchase' | 'added', 'newest' | 'oldest'>>({purchase: 'newest', added: 'newest'})
  const backToTop = () => {
    receiptStart.current?.focus({preventScroll:true})
    window.scrollTo({top:0, behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
  }
  const backToTopButton = <button type="button" className="button ghost" onClick={backToTop}><span aria-hidden="true">↑</span> Наверх</button>
  const [dirty,setDirty]=useState(false)
  const [metadataReviewed,setMetadataReviewed]=useState(false)
  const reviewStatusId=useId()
  const [list,setList]=useState<any[]>([]),[receipt,setReceipt]=useState<any>(null),[items,setItems]=useState<Item[]>([])
  const [receiptTotal,setReceiptTotal]=useState(''),[editIndex,setEditIndex]=useState<number|null>(null),[editMeta,setEditMeta]=useState(false),[deleting,setDeleting]=useState<any>(null)
  const [merchant,setMerchant]=useState(''),[date,setDate]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const refresh=async()=>{
    try{
      const j=await request('/finance/receipts?summary=1')
      const rows=j.data||[]
      setList(rows)
      setReceipt((current:any)=>current?.ocr_status==='CONFIRMED'&&!rows.some((row:any)=>row.id===current.id)?null:current)
    }catch(e){setError(errorText(e))}finally{setHistoryLoading(false)}
  }
  useRealtimeRefresh('finance',refresh,busy||!!deleting||!!receipt&&receipt.ocr_status!=='CONFIRMED')
  useEffect(()=>{void refresh()},[])
  const select=(r:any)=>{
    setDirty(false)
    setMetadataReviewed(false)
    const p=r.review_payload||r.ai_result?.parsed||r.ai_result?.review_payload||{}
    setReceipt(r);setEditIndex(null);setEditMeta(false)
    setReceiptTotal(p.receipt_total!=null?String(p.receipt_total):p.total!=null?String(p.total):'')
    setMerchant(p.merchant||'');setDate(p.date?.slice(0,10)||'')
    setItems((p.items||[]).map((it:any)=>{
      const saved=categories.find(c=>c.id===it.category_id)||categories.find(c=>c.name===it.category)
      const needsCategory=!!it.category_needs_review||!!it.category_id&&!saved
      const category=saved||(!needsCategory?(categories.find(c=>c.name==='Покупки')||categories[0]):undefined)
      return {excluded_duplicate:!!it.excluded_duplicate,name:it.name||'',qty:Number(it.qty)||0,price:Number(it.price)||0,needs_review:!!it.needs_review,
        category_needs_review:needsCategory,category:category?.name||(r.ocr_status==='CONFIRMED'?it.category||'':needsCategory?'':'Покупки'),category_id:category?.id}
    }))
    setError('');setNotice('')
  }
  const upload=async(file:File)=>{if(busy)return;setBusy(true);setError('');try{const image=await preparePhoto(file);const j=await request('/finance/receipts','POST',{file_name:file.name,mime_type:image.slice(5,image.indexOf(';')),image_data:image});setOpenedFromHistory(false);select(j.data);if(j.data.duplicate)setNotice('Этот чек уже загружен в семье. Открыли сохранённый чек — повторные расходы не созданы.');await refresh()}catch(e){setError(errorText(e))}finally{setBusy(false)}}
  useEffect(()=>{if(initialFile&&ready&&consumedFile.current!==initialFile){consumedFile.current=initialFile;void upload(initialFile);onConsumed?.()}},[initialFile,ready])
  const closeReceipt = () => {setReceipt(null);setError('');setNotice('')}
  const open=async(id:string)=>{
    if(busy)return
    if(openedFromHistory&&receipt?.id===id){closeReceipt();return}
    setBusy(true);setError('')
    try{
      const result = await request(`/finance/receipts/${id}`)
      select(result.data);setOpenedFromHistory(true)
    }catch(e){setError(errorText(e))}finally{setBusy(false)}
  }
  useEffect(()=>{
    if(!receipt||receipt.ocr_status!=='AWAITING_DATA'||dirty||busy||items.length)return
    let active=true
    const timer=window.setInterval(()=>{void request(`/finance/receipts/${receipt.id}`).then(j=>{if(active&&j.data.ocr_status!=='AWAITING_DATA'){select(j.data);void refresh()}}).catch(()=>{})},15000)
    return()=>{active=false;window.clearInterval(timer)}
  },[receipt?.id,receipt?.ocr_status,dirty,busy,items.length])
  const update=(index:number,patch:Partial<Item>)=>{setDirty(true);setItems(rows=>rows.map((r,i)=>i===index?{...r,...patch,...(patch.category_id?{category_needs_review:false}:{})}:r))}
  const total=items.reduce((s,i)=>s+Math.round(i.qty*i.price*100)/100,0),finalized=receipt?.ocr_status==='CONFIRMED',confirmed=finalized||receipt?.can_edit===false
  const includedItems = items.filter(item => !item.excluded_duplicate)
  const accountedTotal = includedItems.reduce((sum, item) => sum + Math.round(item.qty * item.price * 100), 0) / 100
  const excludedCount = items.length - includedItems.length
  const duplicates = !confirmed && receipt ? possibleReceiptDuplicates(list, receipt.id, merchant, date, items) : []
  const hasDuplicates = duplicates.some(Boolean)
  const metadataReason=receipt?.review_payload?.review_reason,metadataNeedsReview=!metadataReviewed&&['TOTAL_UNCERTAIN','DATE_UNCERTAIN'].includes(metadataReason)
  const ocrFailureMessage=metadataReason==='OCR_TIMEOUT'?'Сервер не успел обработать чек. Фото сохранено — нажмите «Распознать ещё раз».':metadataReason==='OCR_UNAVAILABLE'?'Распознавание на сервере сейчас недоступно. Фото сохранено — сообщите администратору.':''
  const expected=receiptTotal.trim()===''?null:Number(receiptTotal),balanced=expected!==null&&expected>0&&Math.abs(total-expected)<=0.02,validItems=!!date&&!metadataNeedsReview&&receipt?.qr_state!=='UNSUPPORTED'&&items.length>0&&items.every(i=>i.name.trim()&&i.qty>0&&i.price>0&&!i.needs_review&&(i.excluded_duplicate||!i.category_needs_review||!!i.category_id))
  const problemIndex=items.findIndex(i=>!i.name.trim()||i.qty<=0||i.price<=0||i.needs_review||!i.excluded_duplicate&&i.category_needs_review&&!i.category_id)
  const multipleReceipts=receipt?.review_payload?.review_reason==='MULTIPLE_RECEIPTS'
  const reviewMessage=ocrFailureMessage&&!items.length?'Можно повторить обработку сохранённого фото или заполнить чек вручную.':metadataNeedsReview?(metadataReason==='TOTAL_UNCERTAIN'?'Итог прочитан по-разному. Сверьте сумму с фото и введите её в поле «Итог на чеке».':'Дата прочитана по-разному. Сверьте её с фото и сохраните через карандаш у названия чека.'):multipleReceipts&&!items.length?'Нужно фото одного чека целиком.':receipt?.qr_state==='WAITING'&&!items.length?'Позиции появятся после получения электронного чека.':!date?'Укажите дату покупки через карандаш у названия чека.':expected===null||!Number.isFinite(expected)||expected<=0?'Итог не распознан. Введите сумму с чека в поле выше.':!items.length?'Добавьте хотя бы одну позицию чека.':problemIndex>=0?(items[problemIndex].category_needs_review&&!items[problemIndex].category_id?`Выберите категорию позиции ${problemIndex+1}.`:`Проверьте название, количество и цену позиции ${problemIndex+1}.`):!balanced?`На чеке ${money(expected)} — проверьте позиции. Добавьте пропущенные товары или исправьте цифры.`: 'Всё готово. Нажмите «Подтвердить расходы».'
  const save=async(confirm:boolean)=>{
    if(busy||!receipt)return;setBusy(true);setError('');setNotice('')
    try{
      if(confirm&&!date)throw new Error('Укажите дату покупки с чека перед подтверждением.')
      if(confirm&&metadataNeedsReview)throw new Error('Проверьте и сохраните сумму и дату чека.')
      if(confirm&&(!items.length||items.some(i=>!i.name.trim()||i.qty<=0||i.price<=0||i.needs_review)))throw new Error('Укажите название, количество и цену для каждой позиции.')
      if(confirm&&items.some(i=>!i.excluded_duplicate&&i.category_needs_review&&!i.category_id))throw new Error('Выберите категорию для каждой позиции чека.')
      if(confirm&&!balanced)throw new Error('Сумма позиций не совпадает с итогом чека. Проверьте количество, цены и итог.');
      const payload={merchant,date:date||null,total,receipt_total:expected,items}
      const j=await request(`/finance/receipts/${receipt.id}${confirm?'/confirm':''}`,confirm?'POST':'PATCH',payload)
      if(confirm){setReceipt(null);setItems([]);onSaved(j.data.created_count===0?'Чек сохранён без новых расходов.':`Чек подтверждён. Добавлены расходы на ${money(j.data.total_amount)}.`)}else {setReceipt(j.data);setNotice('Черновик чека сохранён.')}
      await refresh()
    }catch(e){setError(errorText(e))}finally{setBusy(false)}
  }
  const retry=async()=>{if(busy)return;setBusy(true);setError('');try{select((await request(`/finance/receipts/${receipt.id}/retry`,'POST',{})).data);await refresh()}catch(e){setError(errorText(e))}finally{setBusy(false)}}
  const remove=async()=>{
    if(busy||!deleting)return
    setBusy(true);setError('');setNotice('')
    try{
      await request(`/finance/receipts/${deleting.id}`,'DELETE')
      if(receipt?.id===deleting.id){setReceipt(null);setItems([])}
      setList(rows=>rows.filter(row=>row.id!==deleting.id))
      setDeleting(null)
      if(deleting.ocr_status==='CONFIRMED')onSaved('Чек и расходы по нему удалены.')
      else setNotice('Черновик чека удалён.')
      await refresh()
    }catch(e){setError(errorText(e));setDeleting(null)}finally{setBusy(false)}
  }
  const addedTime = (r: {created_at: string}) => Date.parse(r.created_at) || 0
  const purchaseDay = (r: {review_payload?: {date?: string}}) => r.review_payload?.date?.slice(0, 10) || ''
  const history = useMemo(() => [...list].sort((a, b) => {
    const direction = historyOrder[historySort] === 'newest' ? -1 : 1
    if(historySort==='purchase'){
      const aDay = purchaseDay(a)
      const bDay = purchaseDay(b)
      if(Boolean(aDay)!==Boolean(bDay))return aDay ? -1 : 1
      if(aDay!==bDay)return direction * aDay.localeCompare(bDay)
    }
    return direction * (addedTime(a) - addedTime(b))
  }), [list, historySort, historyOrder])
  const openReceiptIndex = openedFromHistory ? history.findIndex(r => r.id === receipt?.id) : -1
  const visibleHistory = history.slice(0, Math.max(visibleReceiptCount, openReceiptIndex + 1))
  const canDelete=(r:any)=>r.can_edit===true
  const deletingSaved = deleting?.ocr_status === 'CONFIRMED'
  const status=(r:any)=>r.ocr_status==='CONFIRMED'?'Расходы сохранены':r.ocr_status==='AWAITING_DATA'?'Ожидаем данные чека':r.ocr_status==='COMPLETED'?'Проверьте позиции':'Нужна проверка'
  const qrMessage=receipt?.qr_state==='WAITING'?'QR-код прочитан. Ожидаем электронный чек с позициями. Запрос повторится автоматически.':receipt?.qr_state==='READY'?'Получены позиции электронного чека. Проверьте категории и подтвердите расходы.':receipt?.qr_state==='NOT_CONFIGURED'?'QR-код прочитан: сумма и дата взяты из него. Позиции распознаны по фото — проверьте их.':receipt?.qr_state==='UNSUPPORTED'?'Это чек возврата или другой операции. Его нельзя сохранить как расход по покупке.':receipt?.qr_state==='ACCESS_ERROR'?'Сервис не принял ключ доступа. Попросите администратора проверить настройку распознавания чеков.':receipt?.qr_state==='LIMIT_EXCEEDED'?'Достигнут лимит запросов сервиса чеков. Сумма и дата сохранены из QR-кода. Можно заполнить позиции вручную или повторить запрос после восстановления лимита.':receipt?.qr_state==='INVALID_QR'?'Сервис не подтвердил реквизиты чека. Попробуйте другое фото или заполните позиции вручную.':['INVALID_DATA','UNAVAILABLE'].includes(receipt?.qr_state)?'Не удалось получить полный электронный чек. Повторите запрос позже или заполните позиции вручную.':''
  const editItem=editIndex===null?null:items[editIndex]
  const inlineReceipt = openReceiptIndex >= 0
  const topReceipt = receipt && !inlineReceipt
  const review = receipt&&<div className="f-receipt-review">
      <Message text={qrMessage}/>
      {!items.length&&<Message text={ocrFailureMessage} error/>}
      {multipleReceipts&&<Message text="На фото несколько чеков. Загрузите отдельное фото нужного чека целиком, чтобы не смешать покупки." error/>}
      <div className="f-receipt-meta"><div className="f-copy"><strong>{merchant||'Чек'} · {date?dateLabel(date):'Дата покупки не указана'}</strong></div>{!confirmed&&<button className="f-icon" disabled={busy} aria-label="Изменить данные чека" onClick={()=>{setDirty(true);setEditMeta(true)}}>✎</button>}</div>
      {!items.length&&!multipleReceipts&&!ocrFailureMessage&&receipt.qr_state!=='WAITING'&&receipt.qr_state!=='UNSUPPORTED'&&<Message text="Фото сохранено, но позиции не удалось прочитать. Загрузите чёткое фото одного чека целиком или добавьте товары вручную."/>}
      {hasDuplicates&&<p className="f-receipt-duplicate-note" role="status">В другом проведённом чеке есть похожие позиции. Проверьте их перед подтверждением.</p>}
      <div className="f-receipt-lines">{items.map((it,index)=><div className="f-receipt-line" key={index}>
        <span className="f-line-index">{index+1}</span><div className="f-copy"><strong title={it.name}>{it.name||'Без названия'}</strong><small>{it.qty>0?it.qty:'?'} × {money(it.price)}{it.needs_review&&<span className="danger"> · Проверьте цифры</span>}</small>{it.excluded_duplicate?<small>Исключена из расходов</small>:confirmed?<small>Категория: {it.category}</small>:<div className="f-line-category"><span>Категория</span><CategorySelect receiptItem={it.name} categories={categories} admin={admin} label={`Категория позиции ${index+1}`} value={it.category_id||''} disabled={busy} onSelect={c=>update(index,{category:c.name,category_id:c.id})} onCreated={onCategoryCreated}/></div>}
          {!confirmed&&(duplicates[index]||it.excluded_duplicate)&&<div className="f-receipt-duplicate-note">
            {duplicates[index]&&<small>Похожая позиция в чеке от {dateLabel(duplicates[index]!)}.</small>}
            <button type="button" className="button ghost" disabled={busy}
              aria-label={`${it.excluded_duplicate?'Вернуть':'Исключить'} позицию ${index+1}`}
              onClick={()=>update(index,{excluded_duplicate:!it.excluded_duplicate})}>
              {it.excluded_duplicate?'Вернуть в расходы':'Исключить как дубль'}
            </button>
          </div>}
        </div><div className="f-line-end"><b>{money(Math.round(it.qty*it.price*100)/100)}</b>{!confirmed&&<button className="f-icon" aria-label={`Изменить позицию ${index+1}`} disabled={busy} onClick={()=>setEditIndex(index)}>✎</button>}</div>
      </div>)}</div>
      {!confirmed&&includedItems.length>0&&<ReceiptRegularMatches key={receipt.id} items={includedItems} date={date} disabled={busy||!date||metadataNeedsReview}/>}
      {!confirmed&&items.some(i=>i.category_needs_review)&&<div className="f-row"><small>Есть позиции без точного подбора категории.</small><Help label="Как проверить категории чека" text="Проверьте категории товаров: при неоднозначном названии оставлена общая категория или пустое поле. Выберите подходящую из списка. Подтверждённый выбор будет учтён для такого же товара в следующих чеках семьи."/></div>}
      {!confirmed&&<div className="f-receipt-tools"><button className="button ghost" disabled={busy} onClick={()=>{setItems(rows=>[...rows,{name:'',qty:1,price:0,category:categories.find(c=>c.name==='Покупки')?.name||categories[0]?.name||'Покупки',category_id:categories.find(c=>c.name==='Покупки')?.id||categories[0]?.id}]);setEditIndex(items.length)}}>＋ Позиция</button><button className="button ghost" disabled={busy} onClick={()=>void retry()}>{busy?'Распознаём…':'Распознать ещё раз'}</button></div>}
      <div className="f-receipt-total"><div><span>{excludedCount ? 'Итого к учёту' : 'Итого по позициям'}</span><b>{items.length?money(accountedTotal):'—'}</b></div>{excludedCount>0&&<div><span>Исключено позиций: {excludedCount}</span>{confirmed&&<small>Итог на чеке: {money(expected ?? total)}</small>}</div>}{!confirmed&&<Field label="Итог на чеке, ₽"><input type="number" inputMode="decimal" min="0.01" step="0.01" placeholder="Введите сумму с чека" value={receiptTotal} disabled={busy} aria-invalid={expected===null||expected<=0} aria-describedby={reviewStatusId} onChange={e=>{setDirty(true);setReceiptTotal(e.target.value);if(metadataReason==='TOTAL_UNCERTAIN')setMetadataReviewed(true)}}/></Field>}<small id={reviewStatusId} aria-live="polite" className={receipt.qr_state==='WAITING'&&!items.length||balanced&&validItems?'f-positive':'danger'}>{finalized?(includedItems.length?'Расходы по чеку сохранены.':'Чек сохранён без новых расходов.'):confirmed?'Изменить и подтвердить этот чек может его автор или администратор семьи.':reviewMessage}</small>{!confirmed&&problemIndex>=0&&<button className="f-review-fix" disabled={busy} onClick={()=>setEditIndex(problemIndex)}>Проверить позицию {problemIndex+1} →</button>}</div>
      {!confirmed&&<div className="f-receipt-submit"><button className="button primary" disabled={busy||!validItems||!balanced} aria-describedby={reviewStatusId} onClick={()=>void save(true)}>{busy?'Сохраняем…':includedItems.length?'Подтвердить расходы':'Сохранить без расходов'}</button><button className="button ghost" disabled={busy} onClick={()=>void save(false)}>Черновик</button></div>}
    {backToTopButton}
  </div>
  return <div className="f-stack f-receipts"><section className="card" ref={receiptStart} tabIndex={-1}><Head title={topReceipt?'Проверка чека':'Чеки'}><div className="f-actions"><Help text="По фискальному QR получаем электронный чек. Линейный штрихкод магазина его не заменяет: такой чек читается по тексту на фото. Снимайте один чек целиком, сверху, не закрывая товары и итог. Расходы создаются после проверки позиций. Для исправления нажмите на карандаш у товара; сумма позиций должна совпасть с итогом чека."/>{topReceipt&&<button className="f-icon" disabled={busy} aria-label="Закрыть чек" onClick={closeReceipt}>×</button>}</div></Head>
    {!topReceipt&&<div className="f-receipt-upload">{[{label:'Сфотографировать чек',camera:true},{label:'Выбрать из галереи',camera:false}].map(({label,camera})=><label key={label} className={`button ${camera?'primary':'secondary'} f-upload ${busy?'f-disabled':''}`}>{busy?'Обрабатываем…':label}<input aria-label={camera?'Сфотографировать чек':'Фото чека'} type="file" accept="image/jpeg,image/png,image/webp" capture={camera?'environment':undefined} disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void upload(f)}}/></label>)}</div>}
    {!inlineReceipt&&<><Message text={error} error/><Message text={notice}/></>}
    {topReceipt&&review}
  </section>
  <section className="card">
    <Head title="История чеков"/>
    {history.length ? <>
      <div className="f-segment" role="group" aria-label="Сортировка чеков">
        <button type="button" aria-pressed={historySort==='purchase'} onClick={()=>setHistorySort('purchase')}>По дате покупки</button>
        <button type="button" aria-pressed={historySort==='added'} onClick={()=>setHistorySort('added')}>По дате добавления</button>
      </div>
      <div className="f-segment" role="group" aria-label="Порядок чеков">
        <button type="button" aria-pressed={historyOrder[historySort]==='newest'} onClick={()=>setHistoryOrder(order=>({...order,[historySort]:'newest'}))}>От новых к старым</button>
        <button type="button" aria-pressed={historyOrder[historySort]==='oldest'} onClick={()=>setHistoryOrder(order=>({...order,[historySort]:'oldest'}))}>От старых к новым</button>
      </div>
      {visibleHistory.map(r=>{
        const opened = receipt?.id === r.id
        const amount = receiptHistoryAmount(r.review_payload)
        const expanded = opened && inlineReceipt
        const panelId = `receipt-review-${r.id}`
        const day = purchaseDay(r)
        const historyDate = historySort==='added' ? `Добавлен ${dateLabel(r.created_at)}` : day ? dateLabel(day) : 'Дата покупки не указана'
        return <div key={r.id}><div className={`f-row f-receipt-history${opened?' f-receipt-history-opened':''}`}>
          <button type="button" className="f-history f-history-open" aria-current={opened?'true':undefined} aria-expanded={!!expanded} aria-controls={expanded?panelId:undefined} disabled={busy} onClick={()=>void open(r.id)}>
            <div className="f-copy">
              <strong>{r.review_payload?.merchant||r.file_name||'Чек'}</strong>
              <small>{historyDate} · {status(r)}</small>
              {opened&&<small className="f-receipt-open-label">Открыт</small>}
            </div>
            {amount!==null&&<b style={{whiteSpace:'nowrap',flexShrink:0}}>{money(amount)}</b>}
            <span aria-hidden="true">{expanded?'⌄':'›'}</span>
          </button>
          {canDelete(r)&&<button type="button" className="f-icon danger" aria-label={`Удалить ${r.ocr_status==='CONFIRMED'?'чек':'черновик'} ${r.review_payload?.merchant||r.file_name||'чека'}`} disabled={busy} onClick={()=>setDeleting(r)}>{r.ocr_status==='CONFIRMED' ? <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg> : '⌫'}</button>}
        </div>
        {expanded&&<section id={panelId} className="f-receipt-history-details" aria-label="Детали чека">
          <Head title="Проверка чека"><button type="button" className="f-icon" disabled={busy} aria-label="Закрыть чек" onClick={closeReceipt}>×</button></Head>
          <Message text={error} error/><Message text={notice}/>
          {review}
        </section>}
        </div>
      })}
      {visibleHistory.length < history.length && <button type="button" className="button ghost"
        onClick={() => setVisibleReceiptCount(visibleHistory.length + 30)}>Показать ещё чеки</button>}
    </>:<Empty>{historyLoading ? 'Загружаем чеки…' : 'Загруженных чеков пока нет.'}</Empty>}
  </section>
  {!receipt&&history.length>0&&backToTopButton}
  {deleting&&<Modal title={deletingSaved?'Удалить сохранённый чек?':'Удалить черновик?'} onClose={()=>setDeleting(null)} busy={busy}><div className="f-form"><p>{deletingSaved?'Чек, его позиции и созданные по нему расходы будут удалены без восстановления.':'Фото и распознанные позиции этого черновика будут удалены.'}</p><div className="f-actions"><button className="button secondary" disabled={busy} onClick={()=>setDeleting(null)}>Отмена</button><button className="button primary f-danger-button" disabled={busy} onClick={()=>void remove()}>{busy?'Удаляем…':deletingSaved?'Удалить чек':'Удалить черновик'}</button></div></div></Modal>}
  {editItem&&editIndex!==null&&<Modal title={`Позиция ${editIndex+1}`} onClose={()=>setEditIndex(null)}><div className="f-form"><div className="f-form-fields"><Field label={`Товар ${editIndex+1}`}><textarea rows={3} maxLength={255} value={editItem.name} onChange={e=>update(editIndex,{name:e.target.value})}/></Field><div className="f-receipt-quantity-price"><Field label="Количество"><input type="number" inputMode="decimal" min="0.001" step="0.001" value={editItem.qty} onChange={e=>update(editIndex,{qty:Number(e.target.value)})}/></Field><Field label="Цена, ₽"><input type="number" inputMode="decimal" min="0.01" step="0.01" value={editItem.price} onChange={e=>update(editIndex,{price:Number(e.target.value)})}/></Field></div><div className="f-field f-receipt-editor-category"><span>Категория</span><CategorySelect receiptItem={editItem.name} categories={categories} admin={admin} value={editItem.category_id||''} onSelect={c=>update(editIndex,{category:c.name,category_id:c.id})} onCreated={onCategoryCreated}/></div></div><div className="f-actions"><button className="button primary" onClick={()=>{update(editIndex,{needs_review:false});setEditIndex(null)}}>Готово</button><button className="button ghost danger" onClick={()=>{setItems(rows=>rows.filter((_,i)=>i!==editIndex));setEditIndex(null)}}>Удалить позицию</button></div></div></Modal>}
  {editMeta&&<Modal title="Данные чека" onClose={()=>setEditMeta(false)}><div className="f-form"><div className="f-form-fields"><Field label="Магазин"><input maxLength={255} value={merchant} onChange={e=>setMerchant(e.target.value)}/></Field><Field label="Дата покупки"><input type="date" value={date} onChange={e=>setDate(e.target.value)}/></Field></div><button className="button primary" onClick={()=>{if(metadataReason==='DATE_UNCERTAIN')setMetadataReviewed(true);setEditMeta(false)}}>Готово</button></div></Modal>}
  </div>
}
function receiptHistoryAmount(payload?: {receipt_total?:number|string|null;total?:number|string|null;items?:Item[]}) {
  if (!payload) return null
  const items = payload.items || []
  if (items.some(item => item.excluded_duplicate)) {
    return items.reduce((sum, item) => item.excluded_duplicate ? sum : sum + Math.round(item.qty * item.price * 100), 0) / 100
  }
  const total = payload.receipt_total ?? payload.total
  if (total != null && total !== '' && Number.isFinite(Number(total))) return Number(total)
  return items.length ? items.reduce((sum, item) => sum + Math.round(item.qty * item.price * 100), 0) / 100 : null
}

function possibleReceiptDuplicates(
  history: {id:string;ocr_status:string;review_payload?:{merchant?:string;date?:string;items?:Item[]}}[],
  receiptId: string, merchant: string, date: string, items: Item[],
) {
  const normalize = (text:string) => text.toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').trim()
  const merchantKey = (name:string) => {
    const key = normalize(name).replace(/\b(ooo|llc)\b/g,'').replace(/(^| )ооо(?= |$)/g,' ').trim()
    return /(^| )(ozon|озон)( |$)|интернет решения/.test(key) ? 'ozon' : key
  }
  const itemKey = (item:Item) => JSON.stringify([normalize(item.name), Number(item.qty), Math.round(item.price * 100)])
  const currentMerchant = merchantKey(merchant)
  const currentDate = Date.parse(date)
  if (!currentMerchant || !Number.isFinite(currentDate)) return []
  const matches = new Map<string,string>()
  for (const candidate of history) {
    const saved = candidate.review_payload
    if (candidate.id === receiptId || candidate.ocr_status !== 'CONFIRMED' || !saved?.date ||
        merchantKey(saved.merchant || '') !== currentMerchant ||
        !(Math.abs(Date.parse(saved.date) - currentDate) <= 30 * 86400000)) continue
    for (const item of saved.items || []) {
      if (!item.excluded_duplicate && item.name) matches.set(itemKey(item), saved.date)
    }
  }
  return items.map(item => matches.get(itemKey(item)))
}

function productTokens(value:string):string[] {
  const ignored=new Set(['шт','штука','штук','кг','г','гр','мл','л','уп','упак','пакет','штучный'])
  return [...new Set(value.toLocaleLowerCase('ru-RU').replace(/ё/g,'е').replace(/[0-9]+([.,][0-9]+)?/g,' ').replace(/[^а-яa-z]+/gi,' ').split(/\s+/).filter(x=>x.length>=3&&!ignored.has(x)))]
}
function productSimilarity(a:string,b:string):number {
  const left=productTokens(a),right=productTokens(b)
  if(!left.length||!right.length)return 0
  const [short,long]=left.length<=right.length?[left,right]:[right,left]
  return short.reduce((sum,token)=>{
    const best=Math.max(0,...long.map(other=>token===other?1:Math.min(token.length,other.length)>=4&&(token.startsWith(other)||other.startsWith(token))?0.82:0))
    return sum+best
  },0)/short.length
}
function ReceiptRegularMatches({items,date,disabled}:{items:Item[];date:string;disabled:boolean}) {
  const [purchases,setPurchases]=useState<any[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[pending,setPending]=useState<number|null>(null),[decisions,setDecisions]=useState<Record<number,string>>({}),[choices,setChoices]=useState<Record<number,string>>({}),[notice,setNotice]=useState('')
  useEffect(()=>{let active=true;request('/planned-purchases?type=RECURRING').then(j=>{if(active)setPurchases(j.data||[])}).catch(e=>{if(active)setError(errorText(e))}).finally(()=>{if(active)setLoading(false)});return()=>{active=false}},[])
  const used=new Set(Object.values(decisions).filter(x=>x.startsWith('PURCHASED:')).map(x=>x.slice(10)))
  const matches=items.map((item,index)=>{
    const candidates=purchases.filter(p=>p.type==='RECURRING'&&p.status==='ACTIVE'&&Number(p.cadence_months)>0&&(!p.last_purchased_at||p.last_purchased_at.slice(0,10)<date)&&!used.has(p.id))
      .map(p=>({purchase:p,score:productSimilarity(item.name,p.name)})).filter(x=>x.score>=0.45).sort((a,b)=>b.score-a.score)
    return {item,index,candidates,ambiguous:candidates.length>1&&candidates[0].score-candidates[1].score<=0.15}
  }).filter(x=>x.candidates.length>0&&!decisions[x.index])
  const dateValid=!!date&&date<=today()
  const decide=async(index:number,purchaseId:string,yes:boolean)=>{
    if(pending!==null||disabled)return
    if(!yes){setDecisions(d=>({...d,[index]:'REJECTED'}));setNotice('Совпадение отклонено. Дата следующей покупки не изменилась.');return}
    if(!purchaseId)return
    if(!dateValid){setError('Проверьте дату чека: для отметки покупки нужна сегодняшняя или прошедшая дата.');return}
    setPending(index);setError('');setNotice('')
    try{
      const j=await request('/planned-purchases/'+purchaseId+'/purchased','POST',{purchased_on:date})
      setPurchases(rows=>rows.map(p=>p.id===purchaseId?j.data:p))
      setDecisions(d=>({...d,[index]:'PURCHASED:'+purchaseId}))
      setNotice('Покупка подтверждена по дате чека '+dateLabel(date)+'. Следующая дата: '+dateLabel(j.data.due_date)+'.')
    }catch(e){setError(errorText(e))}finally{setPending(null)}
  }
  if(loading)return <p className="muted" role="status">Ищем похожие регулярные покупки…</p>
  return <section className="card f-receipt-regular"><h3>Регулярные покупки в этом чеке</h3><p className="muted">Проверьте совпадение. Расписание изменится только после подтверждения кнопкой «Купили» и будет рассчитано от даты чека: {dateLabel(date)}.</p>{error&&<Message text={error} error/>}{notice&&<Message text={notice}/>}
    {matches.map(({item,index,candidates,ambiguous})=>{
      const lineKey=index
      const suggested=candidates[0]?.purchase.id||''
      const chosen=choices[lineKey]??(ambiguous?'':suggested)
      return <div className="f-receipt-regular-match" key={lineKey}><div className="f-copy"><strong>{item.name}</strong><small>{ambiguous?'Найдено несколько похожих регулярных позиций — выберите точную.':'Похоже на «'+candidates[0].purchase.name+'».'}</small></div><Field label="Регулярная позиция"><select value={chosen} disabled={disabled||pending===index} onChange={e=>setChoices(s=>({...s,[lineKey]:e.target.value}))}><option value="">Выберите позицию</option>{candidates.map(({purchase})=><option key={purchase.id} value={purchase.id}>{purchase.name}</option>)}</select></Field><div className="f-actions"><button type="button" className="button primary" disabled={disabled||pending===index||!chosen||!dateValid} onClick={()=>void decide(index,chosen,true)}>{pending===index?'Сохраняем…':'Купили'}</button><button type="button" className="button secondary" disabled={disabled||pending===index} onClick={()=>void decide(index,chosen,false)}>Не покупали</button></div></div>
    })}
    {!matches.length&&!notice&&!error&&<p className="muted">Похожих регулярных покупок не найдено.</p>}{!matches.length&&notice&&<p className="muted">Все найденные совпадения обработаны.</p>}
  </section>
}
function Credits({admin}:{admin:boolean}) {
  const [credits,setCredits]=useState<any[]>([]),[selected,setSelected]=useState(''),[adding,setAdding]=useState(false),[editCredit,setEditCredit]=useState(false)
  const [loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const [hasLoaded,setHasLoaded]=useState(false)
  const [deleting,setDeleting]=useState<{id:string;name:string}|null>(null)
  const [removing,setRemoving]=useState(false),[removeError,setRemoveError]=useState('')
  const remove=async()=>{
    if(!deleting||removing)return
    setRemoving(true);setRemoveError('')
    try{
      await request('/credits/'+deleting.id,'DELETE')
      setCredits(items=>items.filter(item=>item.id!==deleting.id))
      setDeleting(null);setNotice('Кредит удалён.')
      await refresh()
    }catch(e){setRemoveError(errorText(e))}finally{setRemoving(false)}
  }
  const refresh=async()=>{setLoading(true);try{const j=await request('/credits');setCredits(j.data||[]);setHasLoaded(true);setError('')}catch(e){setError(errorText(e))}finally{setLoading(false)}}
  useRealtimeRefresh('finance',refresh,loading||adding||editCredit||!!deleting)
  useEffect(()=>{void refresh()},[])
  const credit=credits.find(c=>c.id===selected)||credits[0]
  return <div className="f-stack credits-screen"><Message text={error} error/><Message text={notice}/><section className="card"><Head title="Кредиты">{admin?<><button className="button secondary" onClick={()=>setAdding(true)}>＋ Добавить</button>{credit&&<button className="credit-icon-button" aria-label="Изменить условия кредита" onClick={()=>setEditCredit(true)}><CreditActionIcon kind="edit"/></button>}</>:<Help text="Кредиты и досрочные платежи добавляет администратор семьи."/>}</Head>
    {loading&&!hasLoaded?<Empty>Загружаем кредиты…</Empty>:credits.length?<div className="f-credit-list">{credits.map(c=><button key={c.id} className="f-credit" aria-pressed={credit?.id===c.id} onClick={()=>{setSelected(c.id);setError('');setNotice('')}}><span className="credit-identity"><strong>{c.name||'Кредит'}</strong><small>{c.type==='INSTALLMENT'?'Рассрочка':'Кредит'}{Number(c.annual_rate)>0?' · '+Number(c.annual_rate)+'%':''} · {c.term_months} мес.</small></span></button>)}</div>:<Empty>Кредиты и рассрочки пока не добавлены.</Empty>}

  </section>

  {credit&&<CreditTools key={credit.id} credit={credit} admin={admin} onSaved={refresh}/>}
  {admin&&credit&&<button className="button secondary" onClick={()=>{setRemoveError('');setDeleting({id:credit.id,name:credit.name||'Кредит'})}}>Удалить кредит</button>}
  {deleting&&<Modal title="Удалить кредит?" busy={removing} onClose={()=>setDeleting(null)}>
    <p>Кредит «{deleting.name}», его график и история всех платежей будут удалены. Отменить удаление в приложении невозможно.</p>
    <Message error text={removeError}/>
    <button className="button secondary" disabled={removing} onClick={()=>setDeleting(null)}>Отмена</button>
    <button className="button primary" disabled={removing} onClick={()=>void remove()}>Удалить кредит</button>
  </Modal>}
  {adding&&<AddCredit onClose={()=>setAdding(false)} onSaved={id=>{setAdding(false);setSelected(id);setNotice('Кредит сохранён.');void refresh()}}/>}
  {editCredit&&credit&&<AddCredit existing={credit} onClose={()=>setEditCredit(false)} onSaved={()=>{setEditCredit(false);setNotice('Условия кредита сохранены.');void refresh()}}/>}
  </div>
}
function AddCredit({onClose,onSaved,existing}:{onClose:()=>void;onSaved:(id:string)=>void;existing?:any}) {
  const [form,setForm]=useState({type:String(existing?.type||'CREDIT'),name:String(existing?.name||''),principal:String(existing?.principal||''),annual_rate:String(existing?.annual_rate||''),standard_payment:String(existing?.standard_payment||''),term_months:String(existing?.term_months||''),start_date:existing?.start_date?.slice(0,10)||today(),first_payment_date:existing?.first_payment_date?.slice(0,10)||today(),recalculation_mode:String(existing?.recalculation_mode||'TERM')})
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const field=(key:keyof typeof form,value:string)=>setForm(f=>({...f,[key]:value}))
  const submit=async(e:FormEvent)=>{e.preventDefault();if(busy)return;setBusy(true);setError('');try{const j=await request(existing?`/credits/${existing.id}`:'/credits',existing?'PATCH':'POST',{...form,principal:Number(form.principal),annual_rate:form.type==='INSTALLMENT'?0:Number(form.annual_rate),standard_payment:Number(form.standard_payment),term_months:Number(form.term_months)});onSaved(j.data.id)}catch(e){setError(errorText(e))}finally{setBusy(false)}}
  if(!existing&&form.type==='CREDIT')return <Modal title="Новый кредит или рассрочка" onClose={onClose} busy={busy}>
    <Field label="Тип"><select aria-label="Тип" disabled={busy} value={form.type} onChange={e=>field('type',e.target.value)}>
      <option value="CREDIT">Кредит</option><option value="INSTALLMENT">Рассрочка</option>
    </select></Field>
    <CreditFromPdf onSaved={onSaved} onBusy={setBusy}/>
  </Modal>
  return <Modal title={existing?"Условия кредита":"Новый кредит или рассрочка"} onClose={onClose} busy={busy}><form className="f-form" onSubmit={submit}><div className="f-form-fields"><Field label="Тип"><select aria-label="Тип" disabled={!!existing} value={form.type} onChange={e=>field('type',e.target.value)}><option value="CREDIT">Кредит</option><option value="INSTALLMENT">Рассрочка</option></select></Field><Field label="Название"><input autoFocus required maxLength={120} placeholder="Введите название" value={form.name} onChange={e=>field('name',e.target.value)}/></Field><div className="f-form-pair"><Field label="Сумма, ₽"><input type="number" required min="0.01" step="0.01" placeholder="0" value={form.principal} onChange={e=>field('principal',e.target.value)}/></Field><Field label="Срок, месяцев"><input type="number" required min="1" max="600" step="1" placeholder="0" value={form.term_months} onChange={e=>field('term_months',e.target.value)}/></Field></div><div className="f-form-pair">{form.type==='CREDIT'&&<Field label="Ставка, % годовых"><input type="number" required min="0" max="100" step="0.0001" placeholder="0" value={form.annual_rate} onChange={e=>field('annual_rate',e.target.value)}/></Field>}<Field label="Платёж в месяц, ₽"><input type="number" required min="0.01" step="0.01" placeholder="0" value={form.standard_payment} onChange={e=>field('standard_payment',e.target.value)}/></Field></div><div className="f-form-pair"><Field label="Дата договора"><input type="date" required value={form.start_date} onChange={e=>field('start_date',e.target.value)}/></Field><Field label="Первый платёж"><input type="date" required min={form.start_date} value={form.first_payment_date} onChange={e=>field('first_payment_date',e.target.value)}/></Field></div><Field label="При досрочном погашении"><select value={form.recalculation_mode} onChange={e=>field('recalculation_mode',e.target.value)}><option value="TERM">Уменьшать срок</option><option value="PAYMENT">Уменьшать платёж</option></select></Field></div><Message text={error} error/><button className="button primary" disabled={busy}>{busy?'Сохраняем…':'Сохранить кредит'}</button></form></Modal>
}
function Budget({categories,admin,onCategoryCreated,onSaved,income,expense}:{categories:Category[];admin:boolean;onCategoryCreated:(c:Category)=>void;onSaved:(s:string)=>void;periodControl:ReactNode;income:number;expense:number}) {
  const [month,setMonth]=useState(today().slice(0,7)),[budget,setBudget]=useState<any>(null),[limit,setLimit]=useState(''),[limits,setLimits]=useState<Record<string,string>>({})
  const [editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[loadedMonth,setLoadedMonth]=useState('')
  const requestId=useRef(0)
  const load=async()=>{
    const version=++requestId.current
    try{
      const [year,m]=month.split('-')
      const j=await request(`/finance/budgets/${year}/${Number(m)}`)
      if(version!==requestId.current)return
      const next=j.data?.budget
      setBudget(next)
      setLimit(next?.total_limit!=null?String(next.total_limit):'')
      setLimits(Object.fromEntries((next?.categories||[]).map((c:any)=>[c.category_id,String(c.limit_amount)])))
      setError('')
      setLoadedMonth(month)
    }catch(e){
      if(version===requestId.current)setError(errorText(e))
    }
  }
  useRealtimeRefresh('finance',load,busy||editing)
  useEffect(()=>{void load();return()=>{requestId.current++}},[month])
  const save=async(e:FormEvent)=>{e.preventDefault();if(busy)return;setBusy(true);setError('');try{await request('/finance/budgets/save','POST',{year:Number(month.slice(0,4)),month:Number(month.slice(5,7)),total_limit:Number(limit),categories:Object.entries(limits).filter(([,value])=>value!=='').map(([category_id,value])=>({category_id,limit_amount:Number(value)}))});setEditing(false);await load();onSaved('Лимиты бюджета сохранены.')}catch(e){setError(errorText(e))}finally{setBusy(false)}}
  const hasLimit=!!budget?.id||Number(budget?.total_limit)>0
  const selectedCategories=[
    ...categories,
    ...(budget?.categories||[]).filter((entry:{category_id:string})=>!categories.some(c=>c.id===entry.category_id))
      .map((entry:{category_id:string;name:string})=>({id:entry.category_id,name:entry.name+' (в архиве)'})),
  ].filter(c=>Object.hasOwn(limits,c.id))
  const availableCategories=categories.filter(c=>!Object.hasOwn(limits,c.id))
  const closeEditor=()=>{setEditing(false);void load()}
  return <div className="f-stack f-budget"><section className="card"><Head title="Бюджет на месяц"><Help text="Лимиты задаются здесь. Доходы, расходы и чеки вносятся в соответствующих вкладках. Общий лимит и лимиты категорий настраивает администратор."/></Head><div className="f-budget-month"><Field label="Месяц"><input type="month" required value={month} onChange={e=>{if(e.target.value){setMonth(e.target.value);setEditing(false)}}}/></Field></div><Message text={editing?'':error} error/>{loadedMonth!==month?(error?null:<Empty>Загружаем бюджет…</Empty>):<><div className="f-metrics f-budget-summary"><div><small>Общий лимит</small><strong>{hasLimit?money(budget.total_limit):'Не задан'}</strong></div><div><small>Потрачено</small><strong>{money(budget?.spent_amount)}</strong></div><div><small>Осталось</small><strong className={hasLimit?(budget.available_amount<0?'danger':'f-positive'):''}>{hasLimit?money(budget.available_amount):'—'}</strong></div></div>{admin&&<button className="button secondary" onClick={()=>{setError('');setEditing(true)}}>Настроить лимиты</button>}
    {(budget?.categories||[]).map((c:any)=><div className="f-row" key={c.category_id}><strong className="f-copy">{c.name}</strong><div className="f-number"><b>{money(c.spent_amount)}</b><small>из {money(c.limit_amount)}</small></div></div>)}</>}
  </section><section className="card"><Head title="Выбранный период обзора"><Help text="Эти суммы соответствуют периоду, выбранному во вкладке «Обзор». Лимиты выше всегда относятся к выбранному месяцу бюджета."/></Head><div className="f-row"><span>Доходы</span><b>{money(income)}</b></div><div className="f-row"><span>Расходы</span><b>{money(expense)}</b></div><div className="f-row"><span>Разница за период</span><b>{money(income-expense)}</b></div></section>
  {editing&&<Modal title="Лимиты бюджета" onClose={closeEditor} busy={busy}><form className="f-form f-budget-editor" onSubmit={save}><div className="f-form-fields"><Field label="Общий лимит, ₽"><input type="number" min="0" step="0.01" inputMode="decimal" required placeholder="0" value={limit} onChange={e=>setLimit(e.target.value)}/></Field><div className="f-budget-limits-head"><strong>По категориям</strong><Help text="Добавляйте только категории, для которых нужен отдельный лимит. Суммы указываются в рублях. Удаление строки убирает лимит категории после сохранения. Общий лимит действует независимо от лимитов категорий."/></div>
    <div className="f-budget-limits">{selectedCategories.map(c=><div className="f-budget-limit" key={c.id}><Field label={c.name}><input aria-label={`Лимит: ${c.name}`} type="number" inputMode="decimal" min="0" step="0.01" required placeholder="0" value={limits[c.id]} onChange={e=>setLimits(values=>({...values,[c.id]:e.target.value}))}/></Field><button type="button" className="f-icon danger" aria-label={`Убрать лимит: ${c.name}`} disabled={busy} onClick={()=>setLimits(values=>{const next={...values};delete next[c.id];return next})}>×</button></div>)}</div>
    <Field label="Добавить лимит"><CategorySelect categories={availableCategories} admin={admin} value="" disabled={busy} label="Добавить лимит категории" onSelect={c=>setLimits(values=>({...values,[c.id]:''}))} onCreated={onCategoryCreated}/></Field>
    </div><Message text={error} error/><div className="f-actions"><button className="button primary" disabled={busy}>{busy?'Сохраняем…':'Сохранить лимиты'}</button><button type="button" className="button ghost" disabled={busy} onClick={closeEditor}>Отмена</button></div></form></Modal>}
  </div>
}
