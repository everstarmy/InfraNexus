import { randomUUID } from 'node:crypto'
import { expect, test, type APIResponse, type Page, type Response } from '@playwright/test'

type RecordVersion = { id: string; version: number }
type ReceiptResult = { accepted_device_count: number; created_part_count: number; action_id: string }

const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC', 'base64')

async function readData<T>(response: APIResponse | Response): Promise<T> {
  const body = await response.json()
  expect(response.status(), `${response.url()} returned business code ${body.code}`).toBe(200)
  return body.data
}

function waitForWrite(page: Page, method: string, path: string | RegExp) {
  return page.waitForResponse(response => {
    const pathname = new URL(response.url()).pathname
    return response.request().method() === method &&
      (typeof path === 'string' ? pathname === `/api/v1${path}` : path.test(pathname))
  })
}

test('real purchase order, partial receiving and idempotent asset creation', async ({ page, context, baseURL }, testInfo) => {
  test.setTimeout(120_000)
  const suffix = randomUUID().slice(0, 8)
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('登录密码', { exact: true }).fill('Smoke!Admin2468')
  await page.getByRole('button', { name: '登录控制台', exact: true }).click()
  await expect(page).not.toHaveURL(/\/login/)

  const write = async <T>(path: string, data: object, method = 'POST', key: string = randomUUID()) =>
    readData<T>(await context.request.fetch(`/api/v1${path}`, {
      method, data, headers: { Origin: baseURL!, 'Idempotency-Key': key },
    }))
  const read = async <T>(path: string) => readData<T>(await context.request.get(`/api/v1${path}`))

  // Prepare prerequisite catalogs through the same authenticated API used by the UI.
  const supplier = await write<RecordVersion>('/vendor-management/companies', { name: `联调供货商 ${suffix}`, type: 3 })
  const center = await write<{ uid: string }>('/locations/nodes', {
    type: 'datacenter', name: `联调中心 ${suffix}`, ext: { address: '测试地址', contact: { name: '测试联系人' } },
  })
  const warehouseName = `联调库房 ${suffix}`
  await write<RecordVersion>('/locations/warehouses', { name: warehouseName, datacenter_id: center.uid })
  const memory = await write<RecordVersion>('/model-management/component-models', {
    manufacturer_id: supplier.id, part_no: `MEM-${suffix}`, name: '32GB DDR5', kind: 'memory',
  })
  const memoryRevisions = `/model-management/component-models/${memory.id}/revisions`
  let memoryRevision = await write<RecordVersion>(memoryRevisions, {})
  const memoryRevisionPath = `${memoryRevisions}/${memoryRevision.id}`
  memoryRevision = await write<RecordVersion>(memoryRevisionPath, {
    expected_version: memoryRevision.version,
    data: { tracking_mode: 'individual', unit: 'piece', spec: { schema_version: 1,
      capacity_bytes: 34359738368, memory_generation: 'DDR5', speed_mt_s: 4800 } },
  }, 'PUT')
  await write(`${memoryRevisionPath}/publish`, { expected_version: memoryRevision.version })

  const model = await write<RecordVersion>('/model-management/device-models', {
    manufacturer_id: supplier.id, model_name: `SRV-${suffix}`, name: '联调服务器', category: 'server',
  })
  const modelPath = `/model-management/device-models/${model.id}`
  await write(`${modelPath}/suppliers`, { supplier_ids: [supplier.id] })
  await write(`${modelPath}/physical-spec`, { expected_version: model.version,
    data: { mounting_type: 'rack', height_u: 2, spec: { schema_version: 1 } } }, 'PUT')
  await write(`${modelPath}/compatibilities`, { part_model_revision_id: memoryRevision.id, evidence_note: '联调兼容清单' })
  let configuration = await write<RecordVersion>(`${modelPath}/revisions`, {})
  const configurationPath = `${modelPath}/revisions/${configuration.id}`
  configuration = await write<RecordVersion>(configurationPath, { expected_version: configuration.version,
    data: { standard_components: [{ part_model_revision_id: memoryRevision.id, quantity: 16, required: true }] } }, 'PUT')
  await write(`${configurationPath}/publish`, { expected_version: configuration.version })

  const order = await write<RecordVersion>('/arrival-orders', { name: `分批验收 ${suffix}`, supplier_id: supplier.id })
  const orderPath = `/arrival-orders/${order.id}`
  const { line } = await write<{ line: RecordVersion }>(`${orderPath}/lines`, {
    expected_version: order.version, device_model_revision_id: configuration.id,
    planned_quantity: 10, configuration_source: 'model',
  })

  await page.goto(orderPath)
  await page.getByLabel('合同编号').fill(`CT-${suffix}`)
  await page.getByLabel('期限类型').selectOption('months')
  await page.locator('input[type=file]').setInputFiles({ name: 'contract.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\n%%EOF') })
  const uploaded = waitForWrite(page, 'POST', `${orderPath}/contracts`)
  await page.getByRole('button', { name: '上传合同', exact: true }).click()
  await readData(await uploaded)
  await expect(page.getByRole('link', { name: 'contract.pdf' })).toBeVisible()
  await page.getByPlaceholder('0.00', { exact: true }).fill('1234.56')
  await page.getByRole('button', { name: '正式提交订单', exact: true }).click()
  const submitted = waitForWrite(page, 'POST', `${orderPath}/submit`)
  await page.getByRole('button', { name: '确认提交并锁价', exact: true }).click()
  expect(await readData(await submitted)).toMatchObject({ state: 'open' })

  await page.getByRole('button', { name: '发起分批验收', exact: true }).click()
  await expect(page).toHaveURL(/\/receipts\/[\w-]+$/)
  const receiptPath = new URL(page.url()).pathname
  const { id: receiptId } = await read<RecordVersion>(receiptPath)

  for (let i = 1; i <= 6; i++) {
    const serial = `SRV-${suffix}-${i}`
    await page.getByRole('button', { name: '添加设备', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '添加待验设备' })
    await dialog.getByRole('combobox').selectOption(line.id)
    await dialog.getByPlaceholder('扫描或输入设备机身序列号').fill(serial)
    const added = waitForWrite(page, 'POST', `${receiptPath}/items`)
    await dialog.getByRole('button', { name: '确定添加', exact: true }).click()
    const { item, receipt_version: receiptVersion } = await readData<{ item: RecordVersion; receipt_version: number }>(await added)
    const itemPath = `${receiptPath}/items/${item.id}`
    await expect(page.getByLabel(/设备序列号 \(SN\)/)).toHaveValue(serial)
    await expect(page.getByText('与计划配置一致', { exact: true })).toBeVisible()
    await page.getByLabel('验收判定 *').selectOption('pass')
    await page.getByRole('button', { name: '库房', exact: true }).click()
    await page.getByRole('option', { name: warehouseName, exact: true }).click()
    await page.locator('#field-configuration_confirmed').getByRole('checkbox').check()
    if (i === 1) {
      await write(receiptPath, { expected_version: receiptVersion, data: { note: '另一会话更新了整单备注' } }, 'PUT')
      const conflict = waitForWrite(page, 'PUT', itemPath)
      await page.getByRole('button', { name: '保存本台信息', exact: true }).click()
      expect((await conflict).status()).toBe(409)
      await page.getByRole('button', { name: '重新加载最新状态', exact: true }).click()
      await expect(page.getByRole('button', { name: '重新加载最新状态', exact: true })).toHaveCount(0)
      await expect(page.getByLabel('验收判定 *')).toHaveValue('pass')
      await expect(page.getByRole('button', { name: '库房', exact: true })).toHaveText(warehouseName)
      await expect(page.locator('#field-configuration_confirmed').getByRole('checkbox')).toBeChecked()
    }
    const saved = waitForWrite(page, 'PUT', itemPath)
    await page.getByRole('button', { name: '保存本台信息', exact: true }).click()
    await readData(await saved)
    const savedPhoto = waitForWrite(page, 'POST', `${itemPath}/photos`)
    await page.locator('#field-photos input[type=file]').setInputFiles({ name: `${serial}.png`, mimeType: 'image/png', buffer: photo })
    await readData(await savedPhoto)
    await expect(page.getByText('现场验收图片凭证 (1 / 20)', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '上传照片', exact: true })).toBeEnabled()
  }

  await page.getByRole('button', { name: '执行预检', exact: true }).click()
  await expect(page.getByText('预检通过 · 允许提交', { exact: true })).toBeVisible()
  await expect(page.getByText('预计生成组件资产：96 件', { exact: true })).toBeVisible()
  const completed = waitForWrite(page, 'POST', `${receiptPath}/complete`)
  await page.getByRole('button', { name: '完成整单验收', exact: true }).click()
  const completedResponse = await completed
  const result = await readData<ReceiptResult>(completedResponse)
  expect(result).toMatchObject({ accepted_device_count: 6, created_part_count: 96 })
  await expect(page.getByText('验收结果汇总与入库台账', { exact: true })).toBeVisible()

  const request = completedResponse.request()
  const key = await request.headerValue('idempotency-key')
  expect(key).toBeTruthy()
  const replay = await write<ReceiptResult>(`${receiptPath}/complete`, request.postDataJSON(), 'POST', key!)
  expect(replay).toMatchObject({ action_id: result.action_id, accepted_device_count: 6, created_part_count: 96 })
  expect(await read(orderPath)).toMatchObject({ state: 'open', accepted_quantity: 6, remaining_quantity: 4 })
  const devices = await read<{ total: number; items: { id: string }[] }>(`/assets/devices?source_receipt_id=${receiptId}`)
  expect(devices.total).toBe(6)
  const baselines = await Promise.all(devices.items.map(device =>
    read<{ component_count: number; photos: { id: string }[] }>(`/assets/devices/${device.id}/original-configuration`)))
  expect(baselines.map(baseline => baseline.component_count)).toEqual(Array(6).fill(16))
  expect(baselines.map(baseline => baseline.photos.length)).toEqual(Array(6).fill(1))
  const installed = await Promise.all(devices.items.map(device =>
    read<{ total: number }>(`/assets/components?current_device_id=${device.id}`)))
  expect(installed.map(components => components.total)).toEqual(Array(6).fill(16))
  await page.getByRole('button', { name: '查看设备资产详情' }).first().click()
  await expect(page.getByText(warehouseName, { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: /到货原始配置/ }).click()
  await expect(page.getByText('到货原始组件基线 (16 件)', { exact: true })).toBeVisible()

  await page.setViewportSize({ width: 1440, height: 1000 })
  const devicePath = '/assets/servers/' + devices.items[0].id
  await page.goto(devicePath)
  await page.getByRole('tab', { name: '采购与验收' }).click()
  const orderLink = page.locator(`a[href="${orderPath}"]`)
  await expect(orderLink).toBeVisible()
  await expect(page.locator(`a[href="${receiptPath}"]`)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('procurement.png') })
  await orderLink.click()
  await expect(page).toHaveURL(new RegExp(orderPath + '$'))
  await page.goBack()
  await expect(page.getByRole('tab', { name: '采购与验收' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.getByRole('tab', { name: '位置与维保' }).click()
  const coverage = page.getByRole('tabpanel')
  await expect(coverage.getByText(warehouseName, { exact: true })).toBeVisible()
  await expect(coverage.getByText('当前维保依据')).toBeVisible()

  type Permission = { id: string; code: string; children?: Permission[] }
  const flatten = (nodes: Permission[]): Permission[] =>
    nodes.flatMap(node => [node, ...flatten(node.children ?? [])])
  const permissions = flatten(await read<Permission[]>('/permissions'))
  const review = async (action: 'approve' | 'accept', path: string, version: number) => {
    const username = action + '-' + suffix
    const password = 'Uat!' + randomUUID()
    const role = await write<{ id: string; edit_revision: number }>('/roles', { name: username, code: username })
    const codes = ['api:POST:/api/v1/work-orders/:id/' + action, 'work-orders:change']
    const grants = permissions.filter(p => codes.includes(p.code))
    expect(grants).toHaveLength(codes.length)
    await write('/roles/' + role.id + '/permissions', {
      permission_ids: grants.map(p => p.id), expected_revision: role.edit_revision,
    })
    await write('/users', { username, password, email: username + '@example.test', role_ids: [role.id] })
    const token = await write<{ access_token: string }>('/auth/token', { username, password })
    return readData<RecordVersion>(await context.request.post('/api/v1' + path + '/' + action, {
      data: { expected_version: version },
      headers: { Authorization: 'Bearer ' + token.access_token, 'Idempotency-Key': randomUUID(), Origin: baseURL! },
    }))
  }
  const maintenanceNumber = 'MA-' + suffix
  const maintenance = await write<RecordVersion>('/work-orders', {
    title: '设备续保 ' + suffix,
    tasks: [
      {
        task_type: 'device.warranty',
        title: '登记维保',
        stage_order: 1,
        sequence: 1,
        payload: {
          warranty: { months: 24, contract_no: maintenanceNumber, provider: '联调服务商' },
          items: [{ device_id: devices.items[0].id }],
        },
      },
    ],
  })
  const workPath = '/work-orders/' + maintenance.id
  const pending = await write<RecordVersion>(workPath + '/submit', {
    expected_version: maintenance.version,
  })
  const approved = await review('approve', workPath, pending.version)
  const awaitingAcceptance = await write<RecordVersion>(workPath + '/submit-acceptance', {
    expected_version: approved.version,
  })
  await review('accept', workPath, awaitingAcceptance.version)
  await page.reload()
  await expect(coverage.getByText('采购合同 · CT-' + suffix, { exact: false })).toBeVisible()
  await expect(coverage.getByText('维保合同 · ' + maintenanceNumber, { exact: true })).toBeVisible()
  await expect(coverage.getByRole('link', { name: '查看登记工单' })).toHaveAttribute(
    'href',
    workPath,
  )
  await expect(coverage.getByText('当前维保依据')).toHaveCount(1)
  await expect(coverage.getByText('当前维保依据').locator('..')).toContainText(maintenanceNumber)
  await page.screenshot({ path: testInfo.outputPath('contracts.png') })
  const observations = '/assets/devices/' + devices.items[0].id + '/observations'
  const snapshot = { observed_at: new Date(Date.now()-60_000).toISOString(), source: '联调采集器',
    health: 'degraded', alerts: [{level:'warning',subject:'风扇 1',message:'转速低于设备告警阈值'}] }
  await write(observations, snapshot)
  const stale = await context.request.post('/api/v1'+observations, {
    data:{...snapshot,observed_at:'2020-01-01T00:00:00Z'}, headers:{Origin:baseURL!, 'Idempotency-Key':randomUUID()},
  })
  expect(stale.status()).toBe(409)
  await page.goto(devicePath)
  await expect(page.getByText('降级',{exact:true})).toBeVisible()
  await expect(page.getByText(/转速低于设备告警阈值/)).toBeVisible()
  const unitsPath = '/assets/devices/'+devices.items[0].id+'/current-configuration/items'
  const unitPage = (pageNumber:number) => read<{items:{part:{internal_code:string}}[]}>(unitsPath+'?page_size=10&page='+pageNumber)
  const firstCode = (await unitPage(1)).items[0].part.internal_code
  await expect(page.getByText(firstCode,{exact:true})).toBeVisible()
  await page.getByTitle('下一页', {exact:true}).click()
  await expect(page.getByText((await unitPage(2)).items[0].part.internal_code,{exact:true})).toBeVisible()
  await expect(page.getByText(firstCode,{exact:true})).toHaveCount(0)
  await page.getByTitle('上一页', {exact:true}).click()
  await expect(page.getByText(firstCode,{exact:true})).toBeVisible()
  await page.screenshot({path:testInfo.outputPath('operations.png')})

})
