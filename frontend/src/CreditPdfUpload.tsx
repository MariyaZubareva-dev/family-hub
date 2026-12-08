import {useEffect,useRef,useState} from 'react'
import {Field,request} from './FinanceScreen'
type Row={date:string;payment:number;principal:number;interest:number;fees:number;balance:number}
type Extracted={rows:{date:string;values:number[]}[];column_count:number;pages:number;source:string;warnings:string[];skipped_lines:number;today?:string;document_date?:string;mapping?:Mapping}
type Mapping={payment:number;principal:number;interest:number;fees:number;balance:number}
const money=(value:number)=>value.toLocaleString('ru-RU',{maximumFractionDigits:2})
const readPdf=(file:File)=>new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve('data:application/pdf;base64,'+String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Не удалось прочитать PDF. Выберите файл ещё раз.'));reader.readAsDataURL(file)})
export function CreditFilePicker({label,accept,disabled,onFile}:{
  label:string;accept:string;disabled:boolean;onFile:(file:File)=>void
}){
  const input=useRef<HTMLInputElement>(null)
  const [filename,setFilename]=useState('')
  return <div className="credit-file-picker">
    <button type="button" className="button secondary" disabled={disabled} onClick={()=>input.current?.click()}>{label}</button>
    <input ref={input} hidden type="file" aria-label={label} accept={accept} disabled={disabled} onChange={event=>{
      const file=event.target.files?.[0]
      event.target.value=''
      if(!file)return
      setFilename(file.name)
      onFile(file)
    }}/>
    {filename&&<span className="credit-file-name">{filename}</span>}
  </div>
}

export default function CreditPdfUpload({creditId,disabled,onBusy,onImported,incomingFile,original}:{creditId:string;disabled:boolean;onBusy:(value:boolean)=>void;onImported:(rows:Row[],opening:number,asOf?:string)=>void;incomingFile?:File|null;original:boolean}){
  const consumed=useRef<File|null>(null)
  const [data,setData]=useState<Extracted|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('')
  const [mapping,setMapping]=useState({payment:-1,principal:-1,interest:-1,fees:-2,balance:-1})
  const upload=async(file:File)=>{
    if(disabled||loading)return
    setError('')
    if(file.size>8*1024*1024){setError('Выберите PDF размером до 8 МБ.');return}
    setLoading(true);onBusy(true)
    try{const result=await request(`/credits/${creditId}/bank-schedule/import-pdf`,'POST',{pdf_data:await readPdf(file)});setData(result.data);setMapping(result.data.mapping??{payment:-1,principal:-1,interest:-1,fees:-2,balance:-1})}catch(e){setError(e instanceof Error?e.message:'Не удалось прочитать PDF.')}finally{setLoading(false);onBusy(false)}
  }
  useEffect(()=>{if(incomingFile&&consumed.current!==incomingFile){consumed.current=incomingFile;void upload(incomingFile)}},[incomingFile])
  const apply=()=>{
    if(!data)return
    setError('')
    const used=Object.values(mapping).filter(value=>value>=0)
    if(used.length!==new Set(used).size){setError('Для разных сумм выберите разные столбцы.');return}
    const rows:Row[]=data.rows.map(row=>({date:row.date,...Object.fromEntries(Object.entries(mapping).map(([field,index])=>[field,index===-2?0:row.values[index]]))} as Row))
    const opening=Math.round((rows[0].principal+rows[0].balance)*100)/100
    let balance=opening,previous=''
    for(let i=0;i<rows.length;i++){
      const row=rows[i]
      if(Object.values(row).some(v=>v===undefined)||row.date<=previous||Math.abs(row.payment-row.principal-row.interest-row.fees)>.021||Math.abs(balance-row.principal-row.balance)>.021){setError(`Строка ${i+1}: суммы или даты не сходятся. Проверьте сопоставление столбцов. Ничего не сохранено.`);return}
      balance=row.balance;previous=row.date
    }
    const today=data.today||new Date().toLocaleDateString('sv-SE')
    const cutoff=data.document_date&&data.document_date<today?data.document_date:today
    let boundary=-1
    for(let i=0;i<rows.length;i++)if(rows[i].date<cutoff)boundary=i
    // A complete bank schedule may include origination and payments already made.
    const origin=rows[0].payment===0&&rows[0].principal===0&&rows[0].interest===0&&rows[0].fees===0
    const start=original?Number(origin):Math.max(boundary+1,Number(origin))
    const future=rows.slice(start)
    if(!future.length){setError('В PDF нет будущих платежей. Загрузите актуальный график банка.');return}
    onImported(future,Math.round((future[0].principal+future[0].balance)*100)/100,start>0?rows[start-1].date:undefined);setData(null)
  }
  return <div className="credit-pdf-import">
    <CreditFilePicker label="Загрузить PDF" accept=".pdf,application/pdf" disabled={disabled||loading} onFile={file=>void upload(file)}/>
    {loading&&<div className="credit-pdf-loading" role="status"><span className="credit-pdf-spinner" aria-hidden="true"/>Извлекаем график из PDF…</div>}
    {error&&<p role="alert" className="f-message f-error">{error}</p>}
    {data&&<section role="region" className="credit-pdf-review" aria-label="Проверка PDF"><div className="f-head"><h3>Сопоставьте столбцы</h3><button type="button" className="f-icon" aria-label="Отменить импорт PDF" onClick={()=>{setData(null);setError('')}}>×</button></div><p className="f-empty">{data.rows.length} строк · {data.pages} стр. · {data.source==='PDF_TEXT'?'текст PDF':'распознавание скана'}</p>{data.warnings.map(warning=><p className="credit-pdf-note" key={warning}>{warning}</p>)}{data.skipped_lines>0&&<p className="credit-pdf-note">Не выделено строк с датами: {data.skipped_lines}. Сверьте количество платежей с PDF и добавьте пропуски вручную.</p>}
      <div className="credit-table-scroll" tabIndex={0} aria-label="Извлечённые суммы PDF"><table className="credit-table"><thead><tr><th>Дата</th>{Array.from({length:data.column_count},(_,i)=><th key={i}>Столбец {i+1}</th>)}</tr></thead><tbody>{data.rows.slice(0,5).map((row,i)=><tr key={i}><td>{row.date}</td>{row.values.map((value,j)=><td key={j}>{money(value)}</td>)}</tr>)}</tbody></table></div>
      <div className="f-form-fields">{([['payment','Платёж'],['principal','Основной долг'],['interest','Проценты'],['fees','Услуги'],['balance','Остаток после платежа']] as const).map(([key,label])=><Field key={key} label={label}><select aria-label={label} value={mapping[key]} onChange={e=>setMapping({...mapping,[key]:Number(e.target.value)})}><option value={-1} disabled>Выберите столбец</option>{(key==='fees'||key==='interest')&&<option value={-2}>Отсутствуют · 0 ₽</option>}{Array.from({length:data.column_count},(_,i)=><option value={i} key={i}>Столбец {i+1} · {money(data.rows[0].values[i])} ₽</option>)}</select></Field>)}</div>
      <button type="button" className="button secondary" disabled={Object.values(mapping).includes(-1)} onClick={apply}>Перенести в график</button>
    </section>}
  </div>
}


type CreditDraft={
  principal:number;annual_rate:number;standard_payment:number;term_months:number;start_date:string;
  bank_schedule:{basis:'ORIGINAL'|'BANK';as_of:string;opening_balance:number;rows:Row[]}
}

export function CreditFromPdf({onSaved,onBusy}:{onSaved:(id:string)=>void;onBusy:(busy:boolean)=>void}){
  const [pdf,setPdf]=useState(''),[name,setName]=useState(''),[busy,setBusy]=useState(false)
  const [draft,setDraft]=useState<CreditDraft|null>(null),[error,setError]=useState('')
  const run=async (action:()=>Promise<void>)=>{
    setBusy(true);onBusy(true);setError('')
    try{await action()}catch(error){setError(error instanceof Error?error.message:'Не удалось обработать график.')}
    finally{setBusy(false);onBusy(false)}
  }
  const load=(file:File)=>{
    setDraft(null);setPdf('')
    if(file.size>8*1024*1024){setError('Выберите PDF размером до 8 МБ.');return}
    void run(async()=>{
      const encoded=await readPdf(file)
      const result=await request('/credits/import-pdf','POST',{pdf_data:encoded})
      setPdf(encoded);setDraft(result.data)
    })
  }
  const original=draft?.bank_schedule.basis==='ORIGINAL'
  const balanceDate=draft?.bank_schedule.as_of.split('-').reverse().join('.')

  return <form className="f-form" onSubmit={event=>{
    event.preventDefault()
    if(!draft||busy)return
    void run(async()=>{
      const result=await request('/credits/import-pdf','POST',{pdf_data:pdf,name:name.trim()||undefined,confirm:true})
      onSaved(result.data.id)
    })
  }}>
    <CreditFilePicker label="Загрузить график банка (PDF)" accept=".pdf,application/pdf" disabled={busy} onFile={load}/>
    {!draft&&!busy&&<p className="credit-pdf-note">Выберите полный график с датой выдачи, первоначальной суммой и платежами до погашения.</p>}
    {busy&&<p role="status">Обрабатываем график…</p>}
    {error&&<p className="f-message f-error" role="alert">{error}</p>}
    {draft&&<>
      <div className="credit-import-guidance" role="status">
        <strong>{original?'Исходный график на дату выдачи':'Актуальный график банка'}</strong>
        <p>Сверьте суммы с PDF и нажмите «Создать кредит».</p>
        <p>{original
          ?'После создания кредита добавьте проведённые досрочки через «Досрочный платёж» на карточке кредита, начиная с самой ранней.'
          :`Платежи по ${balanceDate} включительно уже учтены в остатке. Досрочки после этой даты изменят прогноз, а более ранние записи сохранятся в истории.`}</p>
      </div>
      <Field label="Название"><input placeholder="Кредит" maxLength={120} value={name} onChange={event=>setName(event.target.value)}/></Field>
      <dl className="credit-import-summary">
        <dt>Сумма кредита</dt><dd>{money(draft.principal)} ₽</dd>
        <dt>Ставка по графику</dt><dd>{draft.annual_rate>0?`≈ ${money(draft.annual_rate)}% годовых`:'—'}</dd>
        <dt>Остаток на {balanceDate}</dt><dd>{money(draft.bank_schedule.opening_balance)} ₽</dd>
        <dt>{original?'Ближайший платёж по исходному графику':'Ближайший платёж по графику банка'}</dt><dd>{money(draft.standard_payment)} ₽</dd>
        <dt>Срок по этому графику</dt><dd>{draft.term_months} мес.</dd>
        <dt>Последний платёж</dt><dd>{draft.bank_schedule.rows.at(-1)?.date.split('-').reverse().join('.')}</dd>
      </dl>
      <button className="button primary" disabled={busy}>Создать кредит</button>
    </>}
  </form>
}
