import { expect, test, type Page } from './auth-fixture'
import { readFileSync } from 'node:fs'

async function mockFinance(page:Page) {
  const categories:any[]=[{id:'e1',name:'Продукты',transaction_type:'EXPENSE'},{id:'e2',name:'Покупки',transaction_type:'EXPENSE'},{id:'i1',name:'ЗП',transaction_type:'INCOME'},{id:'i2',name:'Премия',transaction_type:'INCOME'},{id:'i3',name:'Другое',transaction_type:'INCOME'}]
  const transactions:any[]=[],credits:any[]=[],receipts:any[]=[],requests:{path:string;body:any}[]=[]
  let budget:any={total_limit:0,spent_amount:0,available_amount:0,categories:[]}
  await page.route('**/api/v1/**',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname.replace('/api/v1',''),method=req.method()
    const body=method==='GET'||method==='DELETE'?null:req.postDataJSON()
    if(body)requests.push({path,body})
    let data:any=[]
    if(path==='/me')data={id:'u1',family:{id:'f1',role:'ADMIN',visibility:{calendar:true,shopping:true,finance:true}}}
    else if(path==='/finance/categories'){
      if(method==='POST')categories.push({id:'c'+categories.length,...body})
      data=method==='POST'?categories.at(-1):categories
    }else if(path==='/finances'){
      if(method==='POST')transactions.unshift({id:'t'+transactions.length,...body})
      data=method==='POST'?transactions[0]:transactions
    }else if(path==='/finance/analytics'){
      const income=transactions.filter(t=>t.type==='INCOME').reduce((s,t)=>s+Number(t.amount),0),expense=transactions.filter(t=>t.type==='EXPENSE').reduce((s,t)=>s+Number(t.amount),0)
      data={total_income:income,total_expense:expense,balance:income-expense,ranked:[],trend:[{month:'2026-10',label:'Окт',income,expense}]}
    }else if(path==='/credits'){
      if(method==='POST')credits.push({id:'credit'+credits.length,prepayments:[],...body})
      data=method==='POST'?credits.at(-1):credits
    }else if(path.match(/^\/credits\/[^/]+\/prepayments$/)){
      const c=credits.find(c=>path.includes(c.id));const p={id:'pre'+c.prepayments.length,...body};c.prepayments.push(p);data=p
    }else if(path.startsWith('/credit-prepayments/')){
      const p=credits.flatMap(c=>c.prepayments).find(p=>path.endsWith('/'+p.id));Object.assign(p,body);data=p
    }else if(path==='/finance/receipts'){
      if(method==='POST')receipts.push({id:'r1',can_edit:true,file_name:body.file_name,created_at:'2026-12-16',ocr_status:'COMPLETED',review_payload:{merchant:'Магазин',date:'2026-10-20',total:100,items:[{name:'Молоко',qty:1,price:100,category:'Продукты',category_id:'e1'}]}})
      data=method==='POST'?receipts.at(-1):receipts
    }else if(path.startsWith('/finance/receipts/')){
      const r=receipts.find(r=>path.includes('/'+r.id));data=r
      if(method==='DELETE'){receipts.splice(receipts.indexOf(r),1);data=null}
      if(method==='PATCH'){r.review_payload=body}
      if(path.endsWith('/confirm')){r.ocr_status='CONFIRMED';r.review_payload=body;data={total_amount:body.total,created_count:body.items.length};for(const i of body.items)transactions.push({id:'rt'+transactions.length,type:'EXPENSE',amount:i.qty*i.price,category:i.category,occurred_on:body.date})}
    }else if(path==='/finance/budgets/save'){
      budget={...body,spent_amount:0,available_amount:body.total_limit,categories:body.categories.map((c:any)=>({...c,name:categories.find(x=>x.id===c.category_id)?.name,spent_amount:0}))};data={budget}
    }else if(path.startsWith('/finance/budgets/'))data={budget}
    else if(path==='/planned-purchases')data=[{id:'p1',name:'Шампунь',due_date:'2026-11-01',last_purchased_at:'2026-10-01',type:'RECURRING'}]
    await route.fulfill({json:{data}})
  })
  return {categories,transactions,credits,receipts,requests,setBudget:(value:any)=>{budget=value}}
}
const tab=(page:Page,name:string)=>page.getByRole('tab',{name,exact:true}).click()

test('monthly chart tooltips stay inside the viewport at both edges and after resize',async({page})=>{
  await mockFinance(page)
  await page.route('**/api/v1/finance/analytics?*',route=>route.fulfill({json:{data:{total_income:135001,total_expense:24055.7,ranked:[],trend:['Май','Июн','Июл','Авг','Сен','Окт'].map((label,i)=>({month:String(i),label,income:135001,expense:24055.7}))}}}))
  await page.goto('/?section=finance')
  for(const width of [320,393,768]){
    await page.setViewportSize({width,height:852})
    for(const label of ['Май','Июн','Июл','Авг','Сен','Окт']){
      await page.getByRole('button',{name:`Суммы за ${label}`,exact:true}).click()
      const tip=page.getByRole('tooltip')
      await expect(tip).toContainText('135')
      const bounds=await tip.boundingBox()
      expect(bounds!.x).toBeGreaterThanOrEqual(11)
      expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(width-11)
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
      if(label==='Окт')await page.screenshot({path:`test-results/chart-tooltip-${width}.png`,fullPage:true})
      await page.keyboard.press('Escape')
    }
  }
})

test('income history lists authors, excludes expenses, filters dates and loads older entries',async({page})=>{
  const state=await mockFinance(page),date=new Date().toLocaleDateString('sv-SE'),old=`${new Date().getFullYear()-1}-01-15`
  for(let i=0;i<20;i++)state.transactions.push({id:'i'+i,type:'INCOME',category:'ЗП',amount:100,occurred_on:date,creator:{first_name:'Мария'},description:'Текущий доход '+i})
  state.transactions.push({id:'old',type:'INCOME',category:'Премия',amount:500,occurred_on:old,created_at:'2026-10-22T14:30:00Z',creator:{first_name:'Андрей'},description:'Прошлогодняя премия'},{id:'expense',type:'EXPENSE',category:'Продукты',amount:999,occurred_on:date,creator:{first_name:'Другой автор'}})
  await page.setViewportSize({width:320,height:640});await page.goto('/?section=finance');await tab(page,'Доходы')
  const panel=page.getByRole('tabpanel',{name:'Доходы',exact:true})
  await expect(panel.locator('.f-income-summary')).toContainText('Записей: 21')
  await expect(panel.locator('.f-income-summary')).toContainText('2 500 ₽')
  await expect(panel.getByText('Прошлогодняя премия')).toHaveCount(0)
  await panel.getByRole('button',{name:'Показать ещё'}).click()
  await expect(panel.getByText('Прошлогодняя премия')).toBeVisible()
  await expect(panel.getByText(/Автор: Андрей/)).toContainText('15.01.')
  await expect(panel.getByText(/Добавлено:/)).toContainText('22.10.2026')
  await expect(panel.getByText(/Другой автор/)).toHaveCount(0)
  await panel.getByLabel('Период доходов').selectOption('month')
  await expect(panel.getByText('Прошлогодняя премия')).toHaveCount(0)
  await expect(panel.locator('.f-income-summary')).toContainText('2 000 ₽')
  await panel.getByRole('button',{name:'＋ Доход',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'Новый доход'})
  await dialog.getByLabel('Сумма, ₽').fill('250');await dialog.getByLabel('Категория',{exact:true}).selectOption('i1')
  await dialog.getByRole('button',{name:'Сохранить доход'}).click();await expect(dialog).toHaveCount(0)
  await expect(panel.locator('.f-income-summary')).toContainText('2 250 ₽')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

test('transaction list shows authors for income and expenses without overflowing on mobile',async({page})=>{
  const state=await mockFinance(page)
  const date=new Date().toLocaleDateString('sv-SE')
  state.transactions.push(
    {id:'income',type:'INCOME',category:'ЗП',amount:50000,occurred_on:date,creator:{first_name:'Мария',last_name:'Оченьдлиннаяфамилиябезпробелов'}},
    {id:'expense',type:'EXPENSE',category:'Продукты',amount:500,occurred_on:date,creator:{username:'andrey'}},
    {id:'legacy',type:'EXPENSE',category:'Покупки',amount:100,occurred_on:date,creator:null},
  )
  await page.setViewportSize({width:320,height:640})
  await page.goto('/?section=finance')
  await expect(page.getByText(/Автор: Мария Оченьдлиннаяфамилиябезпробелов/)).toBeVisible()
  await expect(page.getByText(/Автор: @andrey/)).toBeVisible()
  await expect(page.getByText(/Автор: Не указан/)).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
})

for(const [type,button,title,name] of [['INCOME','＋ Доход','Новый доход','Аренда'],['EXPENSE','＋ Расход','Новый расход','Здоровье']]){
  test(`create ${type} category from transaction without submitting or losing draft`,async({page})=>{
    const state=await mockFinance(page)
    await page.setViewportSize({width:320,height:640})
    await page.goto('/?section=finance')
    await expect(page.getByRole('button',{name:'Обновить финансы'})).toBeEnabled()
    await page.getByRole('button',{name:button,exact:true}).click()
    const transaction=page.getByRole('dialog',{name:title,exact:true})
    await transaction.getByLabel('Сумма, ₽').fill('1250')
    await transaction.getByLabel('Заметка').fill('Сохраняем введённые данные')
    const select=transaction.getByLabel('Категория',{exact:true})
    await expect(select.locator('option').first()).toHaveText('＋ Добавить новую категорию')
    await select.selectOption('__new__')
    const category=page.getByRole('dialog',{name:type==='INCOME'?'Категория дохода':'Категория расхода',exact:true})
    await category.getByLabel('Название',{exact:true}).fill(name)
    await category.getByRole('button',{name:'Создать категорию',exact:true}).click()
    await expect(category).toHaveCount(0)
    const created=state.categories.find(c=>c.name===name)!
    expect(created.transaction_type).toBe(type)
    await expect(select).toHaveValue(created.id)
    await expect(transaction.getByLabel('Сумма, ₽')).toHaveValue('1250')
    await expect(transaction.getByLabel('Заметка')).toHaveValue('Сохраняем введённые данные')
    expect(state.transactions).toHaveLength(0)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    await page.screenshot({path:`test-results/category-${type.toLowerCase()}-320.png`,fullPage:true})
    await transaction.getByRole('button',{name:type==='INCOME'?'Сохранить доход':'Сохранить расход',exact:true}).click()
    await expect(transaction).toHaveCount(0)
    expect(state.transactions[0]).toMatchObject({type,category:name,category_id:created.id,amount:1250})
  })
}

test('category error and Escape preserve the parent transaction and its selected category',async({page})=>{
  const state=await mockFinance(page)
  await page.route('**/api/v1/finance/categories',route=>route.request().method()==='POST'?route.fulfill({status:422,json:{message:'Категория с таким названием уже существует.'}}):route.fallback())
  await page.goto('/?section=finance')
  await expect(page.getByRole('button',{name:'Обновить финансы'})).toBeEnabled()
  await page.getByRole('button',{name:'＋ Расход',exact:true}).click()
  const transaction=page.getByRole('dialog',{name:'Новый расход',exact:true})
  await transaction.getByLabel('Сумма, ₽').fill('123')
  await transaction.getByLabel('Категория',{exact:true}).selectOption('e1')
  await transaction.getByLabel('Категория',{exact:true}).selectOption('__new__')
  const category=page.getByRole('dialog',{name:'Категория расхода',exact:true})
  await category.getByLabel('Название',{exact:true}).fill('Продукты')
  await category.getByRole('button',{name:'Создать категорию',exact:true}).click()
  await expect(category.getByRole('alert')).toHaveText('Категория с таким названием уже существует.')
  await expect(category.getByLabel('Название',{exact:true})).toHaveValue('Продукты')
  await page.keyboard.press('Escape')
  await expect(category).toHaveCount(0)
  await expect(transaction).toBeVisible()
  await expect(transaction.getByLabel('Категория',{exact:true})).toHaveValue('e1')
  await expect(transaction.getByLabel('Сумма, ₽')).toHaveValue('123')
  expect(state.transactions).toHaveLength(0)
})

test('background finance sync keeps the receipt panel in place', async ({page}) => {
  await mockFinance(page)
  await page.goto('/?section=finance')
  await tab(page, 'Чеки')
  const refresh = page.getByRole('button', {name:'Обновить финансы'})
  const panel = page.getByRole('tabpanel', {name:'Чеки'})
  await expect(refresh).toBeEnabled()
  const before = await panel.boundingBox()
  let finishRefresh = () => {}
  const pending = new Promise<void>(resolve => { finishRefresh = resolve })
  await page.route('**/api/v1/finance/analytics?*', async route => {
    await pending
    await route.fallback()
  })
  try {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('family-hub:realtime-change', {detail:'finance'})))
    await expect(refresh).toBeDisabled()
    await expect(page.getByText('Обновляем данные…')).toHaveCount(0)
    expect((await panel.boundingBox())?.y).toBe(before?.y)
  } finally {
    finishRefresh()
  }
  await expect(refresh).toBeEnabled()
})

test('receipt warns about an Ozon duplicate and recalculates the amount to account for', async ({page}) => {
  const state = await mockFinance(page)
  const rail = {name:'Карниз для штор', qty:1, price:100, category:'Покупки', category_id:'e2'}
  state.receipts.push(
    {id:'prepaid', file_name:'Предоплата', created_at:'2026-12-10', ocr_status:'CONFIRMED', review_payload:{merchant:'ООО «Интернет Решения»', date:'2026-12-09', items:[rail]}},
    {id:'partial', file_name:'Выдача', can_edit:true, created_at:'2026-12-16', ocr_status:'COMPLETED', review_payload:{merchant:'Ozon', date:'2026-12-16', receipt_total:130, items:[rail, {name:'Обработка заказа', qty:1, price:30, category:'Покупки', category_id:'e2'}]}},
  )
  await page.goto('/?section=finance')
  await tab(page, 'Чеки')
  await page.getByRole('button', {name:/Ozon.*Проверьте позиции/}).click()
  const details = page.getByRole('region', {name:'Детали чека'})
  await expect(details.getByText('Похожая позиция в чеке от 09.12.2026.')).toBeVisible()
  await expect(details.getByRole('button', {name:'Исключить позицию 2'})).toHaveCount(0)
  await details.getByRole('button', {name:'Исключить позицию 1'}).click()
  await expect(details.getByText('К учёту · исключено позиций: 1').locator('..')).toContainText('30 ₽')
  await expect(details.getByLabel('Итог на чеке, ₽')).toHaveValue('130')
  await details.getByRole('button', {name:'Черновик', exact:true}).click()
  await expect(details.getByRole('button', {name:'Вернуть позицию 1'})).toBeVisible()
  expect(state.requests.find(r=>r.path==='/finance/receipts/partial'&&r.body)?.body?.items[0].excluded_duplicate).toBe(true)
})

test('receipt history switches dates and marks the open receipt', async ({page}) => {
  const state = await mockFinance(page)
  state.receipts.push(
    {id:'new-purchase', file_name:'Новая покупка', created_at:'2026-12-10', ocr_status:'CONFIRMED', review_payload:{date:'2026-12-09',items:[]}},
    {id:'new-upload', file_name:'Поздняя загрузка', created_at:'2026-12-16', ocr_status:'CONFIRMED', review_payload:{date:'2026-11-20',items:[]}},
    {id:'no-date', file_name:'Чек без даты', created_at:'2026-12-17', ocr_status:'NEEDS_REVIEW', review_payload:{items:[]}},
  )
  await page.setViewportSize({width:393, height:852})
  await page.goto('/?section=finance')
  await tab(page, 'Чеки')
  const rows = page.locator('.f-receipt-history button.f-history-open')
  await expect(rows.locator('strong')).toHaveText(['Новая покупка','Поздняя загрузка','Чек без даты'])
  await expect(rows.last()).toContainText('Дата покупки не указана')
  await page.getByRole('button', {name:'От старых к новым', exact:true}).click()
  await expect(rows.locator('strong')).toHaveText(['Поздняя загрузка','Новая покупка','Чек без даты'])
  await page.getByRole('button', {name:'От новых к старым', exact:true}).click()
  await rows.nth(1).click()
  const opened = page.getByRole('button', {name:/Поздняя загрузка/})
  await expect(opened).toHaveAttribute('aria-current', 'true')
  await expect(opened).toContainText('Открыт')
  const inset = await opened.locator('strong').evaluate(text => {
    const row = text.closest('.f-receipt-history')!
    return text.getBoundingClientRect().left - row.getBoundingClientRect().left
  })
  expect(inset).toBeGreaterThanOrEqual(10)
  await expect(opened).toHaveAttribute('aria-expanded', 'true')
  const details = page.locator('.f-receipt-history-opened + .f-receipt-history-details')
  await expect(details.getByText('Итого по позициям')).toBeVisible()
  await page.getByRole('button', {name:'По дате добавления', exact:true}).click()
  await expect(rows.locator('strong')).toHaveText(['Чек без даты','Поздняя загрузка','Новая покупка'])
  await expect(opened).toContainText('Добавлен 16.12.2026')
  await page.getByRole('button', {name:'От старых к новым', exact:true}).click()
  await expect(rows.locator('strong')).toHaveText(['Новая покупка','Поздняя загрузка','Чек без даты'])
  await page.getByRole('button', {name:'По дате покупки', exact:true}).click()
  await expect(page.getByRole('button', {name:'От новых к старым', exact:true})).toHaveAttribute('aria-pressed','true')
  await expect(opened).toHaveAttribute('aria-current', 'true')
  await opened.click()
  await expect(opened).toHaveAttribute('aria-expanded', 'false')
  await expect(details).toHaveCount(0)
  await expect(opened).not.toHaveAttribute('aria-current', 'true')
})

test('a saved receipt can be deleted after confirmation', async ({page}) => {
  const state = await mockFinance(page)
  state.receipts.push({id:'saved-ozon', file_name:'Ozon', can_edit:true, created_at:'2026-12-01',
    ocr_status:'CONFIRMED', review_payload:{date:'2026-12-01',items:[]}})
  await page.goto('/?section=finance')
  await tab(page, 'Чеки')
  const remove = page.getByRole('button', {name:'Удалить чек Ozon', exact:true})
  await remove.click()
  await page.getByRole('button', {name:'Отмена', exact:true}).click()
  await expect(remove).toBeVisible()
  expect(state.receipts).toHaveLength(1)
  await remove.click()
  await page.getByRole('dialog', {name:'Удалить сохранённый чек?'}).getByRole('button', {name:'Удалить чек', exact:true}).click()
  await expect(page.getByText('Чек и расходы по нему удалены.')).toBeVisible()
  await expect(remove).toHaveCount(0)
  expect(state.receipts).toHaveLength(0)
})

test('returning to the top keeps the open receipt', async ({page}) => {
  const state = await mockFinance(page)
  const items = Array.from({length: 20}, (_, i) => ({
    name: `Товар ${i + 1}`, qty: 1, price: 10, category: 'Продукты', category_id: 'e1',
  }))
  state.receipts.push({id:'long', file_name:'Длинный чек', can_edit:true, created_at:'2026-10-22',
    ocr_status:'COMPLETED', review_payload:{date:'2026-10-22', receipt_total:200, items}})
  await page.setViewportSize({width:393, height:852})
  await page.goto('/?section=finance')
  await tab(page, 'Чеки')
  await page.getByRole('button', {name:/Длинный чек.*Проверьте позиции/}).click()
  const backToTop = page.getByRole('button', {name:'Наверх', exact:true})
  await expect(backToTop).toHaveCount(0)
  await page.getByLabel('Категория позиции 20', {exact:true}).scrollIntoViewIfNeeded()
  await expect(backToTop).toBeInViewport()
  await backToTop.click()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await expect(backToTop).toHaveCount(0)
  await expect(page.getByText('Проверка чека', {exact:true})).toBeVisible()
})

test('receipt creates and selects expense categories in the list and item editor',async({page})=>{
  const state=await mockFinance(page)
  state.receipts.push({id:'r1',can_edit:true,file_name:'Чек',created_at:'2026-10-22',ocr_status:'COMPLETED',review_payload:{receipt_total:100,total:100,date:'2026-10-22',items:[{name:'Молоко',qty:1,price:100,category:'Продукты',category_id:'e1'}]}})
  await page.goto('/?section=finance');await tab(page,'Чеки')
  await page.getByRole('button',{name:/Чек.*Проверьте позиции/}).click()
  const picker=page.getByRole('dialog',{name:'Категория позиции',exact:true})
  const trigger=page.getByLabel('Категория позиции 1',{exact:true})
  await trigger.click()
  const search=picker.getByRole('searchbox',{name:'Найти категорию'})
  await expect(search).not.toBeFocused()
  await search.fill('про')
  await expect(picker.getByRole('button',{name:'Продукты',exact:true})).toBeVisible()
  await expect(picker.getByRole('button',{name:'Покупки',exact:true})).toHaveCount(0)
  await search.fill('Здоровье')
  await picker.getByRole('button',{name:'Создать категорию'}).click()
  let category=page.getByRole('dialog',{name:'Категория расхода',exact:true})
  const categoryName = category.getByLabel('Название', {exact:true})
  const saveCategory = category.getByRole('button', {name:'Создать категорию', exact:true})
  await expect(categoryName).toBeFocused()
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    // Simulate the visual viewport shrinking and panning while layout stays fixed.
    Object.defineProperties(viewport, {
      height: {configurable: true, value: 260},
      offsetTop: {configurable: true, value: 20},
    })
    viewport.dispatchEvent(new Event('resize'))
    viewport.dispatchEvent(new Event('scroll'))
  })
  const keyboardTop = 280
  for (const control of [categoryName, saveCategory]) {
    const bounds = (await control.boundingBox())!
    expect(bounds.y).toBeGreaterThanOrEqual(20)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(keyboardTop)
  }
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Reflect.deleteProperty(viewport, 'height')
    Reflect.deleteProperty(viewport, 'offsetTop')
    viewport.dispatchEvent(new Event('resize'))
  })
  await expect(category).toHaveCSS('bottom', '0px')
  await expect(categoryName).toHaveValue('Здоровье')
  await category.getByRole('button',{name:'Создать категорию',exact:true}).click()
  await expect(category).toHaveCount(0)
  await expect(page.getByLabel('Категория позиции 1',{exact:true})).toHaveText('Здоровье')
  await page.getByRole('button',{name:'Изменить позицию 1',exact:true}).click()
  const item=page.getByRole('dialog',{name:'Позиция 1',exact:true})
  await item.getByLabel('Категория',{exact:true}).click()
  await picker.getByRole('button',{name:'Создать категорию'}).click()
  category=page.getByRole('dialog',{name:'Категория расхода',exact:true})
  await category.getByLabel('Название',{exact:true}).fill('Для детей')
  await category.getByRole('button',{name:'Создать категорию',exact:true}).click()
  await expect(category).toHaveCount(0)
  await expect(item).toBeVisible()
  await expect(item.getByLabel('Категория',{exact:true})).toHaveText('Для детей')
  await expect(item.getByRole('textbox',{name:/Товар 1/})).toHaveValue('Молоко')
  await item.getByRole('button',{name:'Готово',exact:true}).click()
  expect(state.transactions).toHaveLength(0)
  await page.getByRole('button',{name:'Подтвердить расходы',exact:true}).click()
  await expect(page.getByText('Чек подтверждён. Добавлены расходы на 100 ₽.',{exact:true})).toBeVisible()
  expect(state.transactions[0]).toMatchObject({category:'Для детей',amount:100})
})

test('budget can create another category when all existing categories already have limits',async({page})=>{
  const state=await mockFinance(page)
  await page.goto('/?section=finance');await tab(page,'Бюджет')
  await page.getByRole('button',{name:'Настроить лимиты',exact:true}).click()
  const budget=page.getByRole('dialog',{name:'Лимиты бюджета',exact:true})
  await budget.getByLabel('Общий лимит, ₽').fill('10000')
  await budget.getByLabel('Добавить лимит категории',{exact:true}).selectOption('e1')
  await budget.getByLabel('Лимит: Продукты',{exact:true}).fill('1000')
  await budget.getByLabel('Добавить лимит категории',{exact:true}).selectOption('e2')
  await budget.getByLabel('Лимит: Покупки',{exact:true}).fill('2000')
  await budget.getByLabel('Добавить лимит категории',{exact:true}).selectOption('__new__')
  const category=page.getByRole('dialog',{name:'Категория расхода',exact:true})
  await category.getByLabel('Название',{exact:true}).fill('Отпуск')
  await category.getByRole('button',{name:'Создать категорию',exact:true}).click()
  await expect(category).toHaveCount(0)
  await expect(budget.getByLabel('Общий лимит, ₽')).toHaveValue('10000')
  expect(state.requests.filter(r=>r.path==='/finance/budgets/save')).toHaveLength(0)
  await budget.getByLabel('Лимит: Отпуск',{exact:true}).fill('3000')
  await budget.getByRole('button',{name:'Сохранить лимиты',exact:true}).click()
  await expect(budget).toHaveCount(0)
  expect(state.requests.find(r=>r.path==='/finance/budgets/save')!.body.categories).toContainEqual({category_id:state.categories.find(c=>c.name==='Отпуск')!.id,limit_amount:3000})
})

test('family member can select categories without an unavailable create action',async({page})=>{
  await mockFinance(page)
  await page.route('**/api/v1/me',route=>route.fulfill({json:{data:{family:{id:'f1',role:'USER'}}}}))
  await page.goto('/?section=finance')
  await expect(page.getByRole('button',{name:'Обновить финансы'})).toBeEnabled()
  await page.getByRole('button',{name:'＋ Расход',exact:true}).click()
  const select=page.getByRole('dialog',{name:'Новый расход',exact:true}).getByLabel('Категория',{exact:true})
  await expect(select.locator('option[value="__new__"]')).toHaveCount(0)
  await select.selectOption('e1');await expect(select).toHaveValue('e1')
})

test('income and expense categories persist and transaction forms use the correct list',async({page})=>{
  const state=await mockFinance(page)
  await page.goto('/?section=finance')
  await expect(page.getByRole('button',{name:'Обновить финансы'})).toBeEnabled()
  await tab(page,'Категории');await page.getByRole('button',{name:'Доходы',exact:true}).click()
  await expect(page.getByText('ЗП',{exact:true})).toBeVisible();await expect(page.getByText('Продукты',{exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'＋ Категория',exact:true}).click()
  const cat=page.getByRole('dialog',{name:'Категория дохода'})
  await cat.getByLabel('Название').fill('Подработка');await cat.getByRole('button',{name:'Создать категорию'}).click()
  await expect(cat).toHaveCount(0);await expect(page.getByText('Подработка',{exact:true})).toBeVisible()
  await page.reload();await tab(page,'Обзор');await page.getByRole('button',{name:'＋ Доход',exact:true}).click()
  const tx=page.getByRole('dialog',{name:'Новый доход'})
  await expect(tx.getByLabel('Категория').locator('option')).toHaveText(['＋ Добавить новую категорию','Выберите категорию','ЗП','Премия','Другое','Подработка'])
  await tx.getByLabel('Сумма, ₽').fill('50000');await tx.getByLabel('Категория').selectOption('i1');await tx.getByRole('button',{name:'Сохранить доход'}).click()
  await expect(tx).toHaveCount(0);expect(state.transactions[0]).toMatchObject({type:'INCOME',category:'ЗП',category_id:'i1',amount:50000})
  await page.getByRole('button',{name:'＋ Расход',exact:true}).click()
  const expense=page.getByRole('dialog',{name:'Новый расход'})
  await expect(expense.getByLabel('Категория').locator('option')).toHaveText(['＋ Добавить новую категорию','Выберите категорию','Продукты','Покупки'])
  await expense.getByLabel('Сумма, ₽').fill('1200');await expense.getByLabel('Категория').selectOption('e1');await expense.getByRole('button',{name:'Сохранить расход'}).click()
  await expect(expense).toHaveCount(0);expect(state.transactions).toHaveLength(2)
  await expect(page.locator('.f-metrics')).toContainText('48 800 ₽')
  await page.reload();await expect(page.locator('.f-metrics')).toContainText('48 800 ₽')
})

test('photo review, draft edits and confirmation save actual expenses',async({page})=>{
  const state=await mockFinance(page);await page.goto('/?section=finance');await tab(page,'Чеки')
  const image=Buffer.from(readFileSync('../backend/tests/Fixtures/receipt.png.b64','utf8'),'base64')
  await page.getByLabel('Фото чека',{exact:true}).setInputFiles({name:'receipt.png',mimeType:'image/png',buffer:image})
  await page.getByRole('button',{name:'Изменить позицию 1',exact:true}).click()
  await expect(page.getByLabel('Товар 1')).toHaveValue('Молоко')
  await page.getByLabel('Количество',{exact:true}).fill('2')
  await page.getByRole('button',{name:'Готово',exact:true}).click()
  await expect(page.getByRole('button',{name:'Подтвердить расходы'})).toBeDisabled()
  await page.getByLabel('Итог на чеке, ₽').fill('200')
  await page.getByRole('button',{name:'Черновик',exact:true}).click()
  await expect(page.getByRole('status')).toContainText('Черновик чека сохранён.')
  await page.getByRole('button',{name:'Закрыть чек'}).click();await page.getByRole('button',{name:/Магазин.*Проверьте позиции/}).click()
  await page.getByRole('button',{name:'Изменить позицию 1',exact:true}).click()
  await expect(page.getByLabel('Количество',{exact:true})).toHaveValue('2')
  await page.getByRole('button',{name:'Готово',exact:true}).click()
  await page.getByRole('button',{name:'Подтвердить расходы'}).click()
  await expect(page.getByText('Чек подтверждён. Добавлены расходы на 200 ₽.',{exact:true})).toBeVisible()
  expect(state.transactions).toHaveLength(1);expect(state.transactions[0]).toMatchObject({amount:200,occurred_on:'2026-10-20'})
  expect(state.requests.find(r=>r.path==='/finance/receipts')?.body.image_data).toBe('data:image/png;base64,'+image.toString('base64'))
  await page.reload();await tab(page,'Чеки');await expect(page.getByText('20.10.2026 · Расходы сохранены')).toBeVisible()
})

test('credit, historical prepayment and its purpose persist after reload',async({page})=>{
  const state=await mockFinance(page);await page.goto('/?section=finance');await tab(page,'Кредиты')
  await page.getByRole('button',{name:'＋ Добавить',exact:true}).click()
  const form=page.getByRole('dialog',{name:'Новый кредит или рассрочка'})
  await form.getByRole('combobox',{name:'Тип',exact:true}).selectOption('INSTALLMENT');await form.getByLabel('Название',{exact:true}).fill('Рассрочка на технику')
  await form.getByLabel('Сумма, ₽',{exact:true}).fill('12000');await form.getByLabel('Срок, месяцев').fill('12');await form.getByLabel('Платёж в месяц, ₽').fill('1000')
  await form.getByLabel('Дата договора').fill('2026-01-01');await form.getByLabel('Первый платёж').fill('2026-02-01');await form.getByRole('button',{name:'Сохранить кредит'}).click()
  await expect(form).toHaveCount(0);await expect(page.getByRole('button',{name:/Рассрочка на технику/})).toBeVisible()
  await page.getByRole('button',{name:'Досрочный платёж',exact:true}).click();let early=page.getByRole('dialog',{name:'Досрочный платёж',exact:true});await early.getByLabel('Дата оплаты',{exact:true}).fill('2026-03-01');await early.getByLabel('Сумма оплаты, ₽').fill('1500');await early.getByLabel('Проценты при досрочном платеже').selectOption('NEXT_PAYMENT');await early.getByRole('button',{name:'Сохранить платёж',exact:true}).click();await expect(early).toHaveCount(0)
  await page.getByRole('tab',{name:'История',exact:true}).click();await page.getByRole('button',{name:'Изменить досрочный платёж от 01.03.2026',exact:true}).click();early=page.getByRole('dialog',{name:'Изменить досрочный платёж'});await early.getByRole('combobox',{name:'Назначение',exact:true}).selectOption('PAYMENT');await early.getByRole('button',{name:'Сохранить оплату',exact:true}).click();await expect(early).toHaveCount(0)
  await page.reload();await tab(page,'Кредиты');await page.getByRole('tab',{name:'История',exact:true}).click();await expect(page.locator('.credit-history-row')).toContainText('Уменьшение платежа')
  expect(state.credits[0]).toMatchObject({type:'INSTALLMENT',annual_rate:0});expect(state.credits[0].prepayments).toHaveLength(1);expect(state.credits[0].prepayments[0].interest_policy).toBe('NEXT_PAYMENT')
})

test('budget saves limits and duplicate stocks tab is removed',async({page})=>{
  const state=await mockFinance(page);await page.goto('/?section=finance');await tab(page,'Бюджет')
  await page.getByRole('button',{name:'Настроить лимиты'}).click();await page.getByLabel('Общий лимит, ₽').fill('20000');await page.getByLabel('Добавить лимит категории').selectOption('e1');await page.getByLabel('Лимит: Продукты',{exact:true}).fill('5000');await page.getByRole('button',{name:'Сохранить лимиты'}).click()
  await expect(page.getByText('Лимиты бюджета сохранены.',{exact:true})).toBeVisible()
  expect(state.requests.find(r=>r.path==='/finance/budgets/save')?.body).toMatchObject({total_limit:20000,categories:[{category_id:'e1',limit_amount:5000}]})
  await page.reload();await tab(page,'Бюджет');await expect(page.getByText('20 000 ₽',{exact:true})).toHaveCount(2)
  await expect(page.getByRole('tab',{name:'Запасы',exact:true})).toHaveCount(0)
})

for(const width of [320,393,768])test(`finance tabs, dialogs and prepayments fit ${width}px`,async({page})=>{
  const state=await mockFinance(page)
  state.credits.push({id:'c1',name:'Ипотека с очень длинным названием банка',principal:4800000,annual_rate:8,standard_payment:34825.63,term_months:240,type:'CREDIT',start_date:'2026-01-01',first_payment_date:'2026-02-01',recalculation_mode:'TERM',prepayments:[{id:'p1',paid_on:'2026-06-04',amount:20222.2,recalculation_mode:'PAYMENT'}]})
  await page.setViewportSize({width,height:852});await page.goto('/?section=finance');await expect(page.getByRole('button',{name:'Обновить финансы'})).toBeEnabled();await page.evaluate(()=>document.fonts.ready)
  await expect(page.getByText(/LIVE v07|Teal|POST \/|CoinKeeper/)).toHaveCount(0)
  for(const name of ['Обзор','Категории','Чеки','Кредиты','Бюджет']){
    await tab(page,name);await expect(page.getByRole('tabpanel').first()).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if(['Обзор','Категории','Кредиты'].includes(name))await page.screenshot({path:`test-results/finance-${name==='Обзор'?'overview':name==='Категории'?'categories':'credits'}-${width}.png`,fullPage:true})
    if(name==='Кредиты'){
          const hero=page.locator('.credit-overview');expect(await hero.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
      await page.getByRole('button',{name:'＋ Добавить',exact:true}).click();const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);await page.screenshot({path:`test-results/finance-credit-form-${width}.png`});await page.keyboard.press('Escape')
    }
  }
})

test('failed save keeps form data and shows a human-readable error',async({page})=>{
  await mockFinance(page);await page.route('**/api/v1/finances',async route=>{if(route.request().method()==='POST')await route.fulfill({status:500,json:{message:'SQLSTATE sensitive database error'}});else await route.fallback()})
  await page.goto('/?section=finance');await page.getByRole('button',{name:'＋ Доход',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Новый доход'});await dialog.getByLabel('Сумма, ₽').fill('100');await dialog.getByLabel('Категория').selectOption('i1');await dialog.getByRole('button',{name:'Сохранить доход'}).click()
  await expect(dialog.getByRole('alert')).toHaveText('Сервер временно недоступен. Попробуйте ещё раз позже.');await expect(dialog.getByLabel('Сумма, ₽')).toHaveValue('100');await expect(page.getByText(/SQLSTATE/)).toHaveCount(0)
})

for(const width of [320,393,768])test(`numbered receipt review is compact at ${width}px`,async({page})=>{
  const state=await mockFinance(page)
  state.receipts.push({id:'r2',file_name:'numbered.jpg',can_edit:true,created_at:'2026-10-21',ocr_status:'COMPLETED',review_payload:{date:'2026-10-17',total:8663,receipt_total:8663,items:[{name:'Пункт выдачи товаров',qty:1,price:1,category:'Покупки',category_id:'e2'},{name:'Кресло подвесное Ami БАУНТИ 325795859 1-но местное до 120 кг коричневый',qty:1,price:8662,category:'Покупки',category_id:'e2'}]}})
  await page.setViewportSize({width,height:852});await page.goto('/?section=finance');await tab(page,'Чеки')
  await page.getByRole('button',{name:/numbered.jpg.*Проверьте позиции/}).click()
  await page.evaluate(()=>document.fonts.ready)
  await expect(page.locator('.f-receipt-line')).toHaveCount(2)
  await expect(page.getByText('Всё готово. Нажмите «Подтвердить расходы».',{exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Подтвердить расходы'})).toBeEnabled()
  const sizes=await page.evaluate(()=>{
    const lines=[...document.querySelectorAll('.f-receipt-line')].map(el=>el.getBoundingClientRect().height)
    const card=document.querySelector('.f-receipts>.card')!.getBoundingClientRect()
    return {scroll:document.documentElement.scrollWidth,width:innerWidth,lines,cardHeight:card.height}
  })
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.width)
  expect(Math.max(...sizes.lines)).toBeLessThanOrEqual(125)
  expect(sizes.cardHeight).toBeLessThan(560)
  await expect(page.getByRole('button',{name:'Подтвердить расходы'})).toBeInViewport()
  await page.screenshot({path:`test-results/receipt-review-${width}.png`,fullPage:true})
  await page.getByRole('button',{name:'Изменить позицию 2',exact:true}).click()
  const editor=page.getByRole('dialog',{name:'Позиция 2',exact:true})
  await expect(editor.getByLabel('Товар 2')).toHaveValue(/Кресло подвесное/)
  await editor.getByLabel('Цена, ₽').fill('8862');await editor.getByRole('button',{name:'Готово',exact:true}).click()
  await expect(page.getByRole('button',{name:'Подтвердить расходы'})).toBeDisabled()
  await expect(page.getByText(/На чеке 8.*663 ₽ — проверьте позиции/)).toBeVisible()
})

test('camera capture and draft deletion persist without creating expenses',async({page})=>{
  const state=await mockFinance(page);await page.goto('/?section=finance');await tab(page,'Чеки')
  const camera=page.getByLabel('Сфотографировать чек',{exact:true})
  await expect(camera).toHaveAttribute('capture','environment')
  await expect(page.getByLabel('Фото чека',{exact:true})).not.toHaveAttribute('capture')
  const image=Buffer.from(readFileSync('../backend/tests/Fixtures/receipt.png.b64','utf8'),'base64')
  await camera.setInputFiles({name:'camera.jpg',mimeType:'image/jpeg',buffer:image})
  await expect(page.getByRole('button',{name:'Подтвердить расходы'})).toBeEnabled()
  await page.getByRole('button',{name:'Удалить черновик Магазин',exact:true}).click()
  let dialog=page.getByRole('dialog',{name:'Удалить черновик?'})
  await dialog.getByRole('button',{name:'Отмена',exact:true}).click()
  expect(state.receipts).toHaveLength(1)
  await page.getByRole('button',{name:'Удалить черновик Магазин',exact:true}).click()
  dialog=page.getByRole('dialog',{name:'Удалить черновик?'})
  await dialog.getByRole('button',{name:'Удалить черновик',exact:true}).click()
  await expect(page.getByText('Черновик чека удалён.',{exact:true})).toBeVisible()
  expect(state.receipts).toHaveLength(0);expect(state.transactions).toHaveLength(0)
  await page.reload();await tab(page,'Чеки')
  await expect(page.getByText('Загруженных чеков пока нет.',{exact:true})).toBeVisible()
})

test('missing total has a visible next step and item categories persist into expenses',async({page})=>{
  const state=await mockFinance(page)
  state.receipts.push({id:'r3',file_name:'review.jpg',can_edit:true,created_at:'2026-10-21',ocr_status:'NEEDS_REVIEW',review_payload:{total:null,receipt_total:null,items:[{name:'Молоко',qty:1,price:100,category:'Покупки',category_id:'e2',needs_review:true}]}})
  await page.setViewportSize({width:320,height:852})
  await page.goto('/?section=finance');await tab(page,'Чеки')
  await page.getByRole('button',{name:/review.jpg.*Нужна проверка/}).click()
  const confirm=page.getByRole('button',{name:'Подтвердить расходы'})
  await expect(confirm).toBeDisabled()
  await expect(page.getByText('Итог не распознан. Введите сумму с чека в поле выше.',{exact:true})).toBeVisible()
  const total=page.getByLabel('Итог на чеке, ₽',{exact:true})
  await expect(total).toBeVisible();await total.fill('100')
  await expect(confirm).toBeDisabled()
  await page.getByRole('button',{name:'Проверить позицию 1 →',exact:true}).click()
  await expect(page.getByRole('dialog',{name:'Позиция 1',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Готово',exact:true}).click()
  await page.getByLabel('Категория позиции 1',{exact:true}).click()
  await page.getByRole('dialog',{name:'Категория позиции'}).getByRole('button',{name:'Продукты',exact:true}).click()
  await expect(confirm).toBeEnabled()
  await page.screenshot({path:'test-results/receipt-ready-320.png',fullPage:true})
  await page.getByRole('button',{name:'Черновик',exact:true}).click()
  await expect(page.getByText('Черновик чека сохранён.',{exact:true})).toBeVisible()
  await page.reload();await tab(page,'Чеки');await page.getByRole('button',{name:/review.jpg.*Нужна проверка/}).click()
  await expect(page.getByLabel('Категория позиции 1',{exact:true})).toHaveText('Продукты')
  await expect(page.getByLabel('Итог на чеке, ₽',{exact:true})).toHaveValue('100')
  await page.getByRole('button',{name:'Подтвердить расходы'}).click()
  expect(state.transactions[0]).toMatchObject({amount:100,category:'Продукты'})
})

for(const {width,height} of [{width:320,height:852},{width:393,height:852},{width:768,height:852},{width:320,height:480}])test(`all action dialogs fit the Family style at ${width}x${height}`,async({page})=>{
  const state=await mockFinance(page)
  state.receipts.push({id:'modal-receipt',file_name:'dialogs.jpg',can_edit:true,created_at:'2026-10-21',ocr_status:'COMPLETED',review_payload:{merchant:'Магазин',date:'2026-10-17',total:100,receipt_total:100,items:[{name:'Товар с длинным названием для проверки редактирования',qty:1,price:100,category:'Покупки',category_id:'e2'}]}})
  await page.setViewportSize({width,height});await page.goto('/?section=finance')
  await expect(page.getByRole('button',{name:'Обновить финансы'})).toBeEnabled()
  const check=async(title:string,file:string)=>{
    const d=page.getByRole('dialog',{name:title,exact:true});await expect(d).toBeVisible()
    const first=d.locator('input:not([type=hidden]),textarea,select').first()
    if(await first.count()){
      await expect(first).toBeFocused()
      expect(await first.evaluate(el=>parseFloat(getComputedStyle(el).borderTopWidth))).toBe(0)
    }
    const layout=await d.evaluate(el=>({width:el.getBoundingClientRect().width,scroll:el.scrollWidth,client:el.clientWidth,top:el.getBoundingClientRect().top,bottom:el.getBoundingClientRect().bottom}))
    expect(layout.width).toBeLessThanOrEqual(Math.min(width,480));expect(layout.scroll).toBeLessThanOrEqual(layout.client)
    expect(layout.top).toBeGreaterThanOrEqual(0);expect(layout.bottom).toBeLessThanOrEqual(height)
    await page.keyboard.press(await first.count()?'Shift+Tab':'Tab')
    expect(await d.evaluate(el=>el.contains(document.activeElement))).toBe(true)
    const action=d.locator('.f-form>.button:last-child,.f-form>.f-actions:last-child .button').last()
    await action.scrollIntoViewIfNeeded();await expect(action).toBeInViewport()
    await page.screenshot({path:`test-results/action-${file}-${width}x${height}.png`})
    await page.keyboard.press('Escape');await expect(d).toHaveCount(0)
  }
  for(const [button,title,file] of [['＋ Доход','Новый доход','income'],['＋ Расход','Новый расход','expense']]){
    const trigger=page.getByRole('button',{name:button,exact:true});await trigger.click();await check(title,file);await expect(trigger).toBeFocused()
  }
  await tab(page,'Категории')
  for(const [kind,title,file] of [['Расходы','Категория расхода','expense-category'],['Доходы','Категория дохода','income-category']]){
    await page.getByRole('button',{name:kind,exact:true}).click();const trigger=page.getByRole('button',{name:'＋ Категория',exact:true});await trigger.click();await check(title,file);await expect(trigger).toBeFocused()
  }
  await tab(page,'Бюджет');await page.getByRole('button',{name:'Настроить лимиты',exact:true}).click();await check('Лимиты бюджета','budget')
  await tab(page,'Кредиты');await page.getByRole('button',{name:'＋ Добавить',exact:true}).click();await check('Новый кредит или рассрочка','credit')
  await tab(page,'Чеки');await page.getByRole('button',{name:/Магазин.*Проверьте позиции/}).click()
  await page.getByRole('button',{name:'Изменить данные чека',exact:true}).click();await check('Данные чека','receipt')
  await page.getByRole('button',{name:'Изменить позицию 1',exact:true}).click();await check('Позиция 1','item')
  await page.getByRole('button',{name:'Удалить черновик Магазин',exact:true}).click();await check('Удалить черновик?','delete')
})

for(const width of [320,393,768])test(`budget is compact and optional category limits persist at ${width}px`,async({page})=>{
  const state=await mockFinance(page)
  state.setBudget({id:null,total_limit:0,spent_amount:10663,available_amount:-10663,categories:[]})
  for(let n=0;n<20;n++)state.categories.push({id:'extra'+n,name:'Дополнительная категория '+n,transaction_type:'EXPENSE'})
  await page.setViewportSize({width,height:852});await page.goto('/?section=finance');await tab(page,'Бюджет')
  await expect(page.getByText('Не задан',{exact:true})).toBeVisible()
  await expect(page.locator('.f-budget-summary .danger')).toHaveCount(0)
  const card=page.locator('.f-budget>.card').first()
  expect(await card.evaluate(el=>el.getBoundingClientRect().height)).toBeLessThan(280)
  await page.screenshot({path:`test-results/budget-summary-${width}.png`,fullPage:true})
  await page.getByRole('button',{name:'Настроить лимиты',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'Лимиты бюджета',exact:true})
  await expect(dialog.getByRole('spinbutton')).toHaveCount(1)
  await dialog.getByLabel('Общий лимит, ₽',{exact:true}).fill('20000')
  await dialog.getByLabel('Добавить лимит категории',{exact:true}).selectOption('e1')
  await dialog.getByLabel('Лимит: Продукты',{exact:true}).fill('5000')
  await dialog.getByLabel('Добавить лимит категории',{exact:true}).selectOption('e2')
  await dialog.getByLabel('Лимит: Покупки',{exact:true}).fill('6000')
  await expect(dialog.getByRole('spinbutton')).toHaveCount(3)
  await expect(dialog.getByLabel('Добавить лимит категории').locator('option[value=e1]')).toHaveCount(0)
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  await page.screenshot({path:`test-results/budget-editor-${width}.png`})
  await dialog.getByRole('button',{name:'Сохранить лимиты',exact:true}).click()
  await expect(dialog).toHaveCount(0)
  await page.reload();await tab(page,'Бюджет');await page.getByRole('button',{name:'Настроить лимиты',exact:true}).click()
  await expect(dialog.getByLabel('Лимит: Продукты',{exact:true})).toHaveValue('5000')
  await dialog.getByRole('button',{name:'Убрать лимит: Продукты',exact:true}).click()
  await dialog.getByRole('button',{name:'Отмена',exact:true}).click()
  await page.getByRole('button',{name:'Настроить лимиты',exact:true}).click()
  await expect(dialog.getByLabel('Лимит: Продукты',{exact:true})).toHaveValue('5000')
  await dialog.getByRole('button',{name:'Убрать лимит: Продукты',exact:true}).click()
  await dialog.getByRole('button',{name:'Сохранить лимиты',exact:true}).click()
  await expect(dialog).toHaveCount(0)
  expect(state.requests.filter(r=>r.path==='/finance/budgets/save').at(-1)?.body.categories).toEqual([{category_id:'e2',limit_amount:6000}])
})
