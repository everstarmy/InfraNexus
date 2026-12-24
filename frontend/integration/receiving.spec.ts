import { choose } from '../e2e/fixtures/select'
import { changeCameraLabel, installLabelCamera, qrLabelPhoto } from './serial-camera'
import { readFile } from 'node:fs/promises'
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
  const warehouse = await write<RecordVersion>('/locations/warehouses', { name: warehouseName, datacenter_id: center.uid })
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
  await choose(page.getByLabel('期限类型'), 'months')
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
    await choose(dialog.getByRole('combobox'), line.id)
    await expect(page.getByRole("listbox")).toHaveCount(0)
    const snField = dialog.getByPlaceholder('扫描或输入设备机身序列号')
    if (i === 1) {
      await page.setViewportSize({ width: 390, height: 844 })
      const camera = dialog.getByRole('button', { name: '相机扫码' })
      await expect(camera).toBeInViewport({ ratio: 1 })
      await expect.poll(() => dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await installLabelCamera(page, serial)
      const decoder = page.waitForEvent('worker', {
        predicate: worker => worker.url().includes('barcode.worker'), timeout: 10000,
      })
      await camera.click()
      await decoder
      await expect(snField).toHaveValue(serial)
      // A failed worker would silently load the WASM decoder in the page instead.
      expect(await page.evaluate(() => performance.getEntriesByType('resource')
        .some(entry => entry.name.endsWith('.wasm')))).toBe(false)
      await expect(page.getByRole('dialog', { name: '扫描序列号' })).toHaveCount(0)
      await page.setViewportSize({ width: 1440, height: 900 })
    } else {
      await snField.fill(serial)
    }
    const added = waitForWrite(page, 'POST', `${receiptPath}/items`)
    await dialog.getByRole('button', { name: '确定添加', exact: true }).click()
    const { item, receipt_version: receiptVersion } = await readData<{ item: RecordVersion; receipt_version: number }>(await added)
    const itemPath = `${receiptPath}/items/${item.id}`
    await expect(page.getByLabel(/设备序列号 \(SN\)/)).toHaveValue(serial)
    await expect(page.getByText('与计划配置一致', { exact: true })).toBeVisible()
    if (i === 1) {
      await choose(page.getByLabel('验收判定 *'), 'reject')
      await expect(page.getByRole('button', { name: '拒收原因', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '入库库房', exact: true })).toHaveCount(0)
    }
    if (i === 1) {
      await page.getByLabel('现场验收人').fill('张工')
      await page.getByLabel('验收备注').fill('机房一期')
    }
    if (i === 2) {
      await page.getByLabel('验收备注').fill('本台独立记录')
      await page.getByRole('button', { name: '沿用上一台' }).click()
      await expect(page.getByLabel('现场验收人')).toHaveValue('张工')
      await expect(page.getByLabel('验收备注')).toHaveValue('本台独立记录')
      await expect(page.getByLabel('验收判定 *').locator('[data-slot="select-value"]')).toHaveText('待检 (pending)')
      await expect(page.getByLabel(/设备序列号 \(SN\)/)).toHaveValue(serial)
      await expect(page.locator('#field-configuration_confirmed').getByRole('checkbox')).not.toBeChecked()
      await expect(page.getByRole('button', { name: '库房', exact: true })).toHaveText(warehouseName)
    }
    if (i === 3) {
      const rows = page.locator('[id^="component-row-"]')
      const slot = rows.first().getByLabel('组件槽位')
      await page.locator('#field-configuration_confirmed').getByRole('checkbox').check()
      await slot.fill('DIMM_A1')
      await expect(page.getByRole('button', { name: '保存本台信息' })).toBeDisabled()
      const patch = waitForWrite(page, 'PATCH', /\/components\/[^/]+$/)
      await rows.first().getByRole('button', { name: '保存', exact: true }).click()
      expect(await readData(await patch)).toMatchObject({ item: { slot_key: 'DIMM_A1' } })
      await expect(page.locator('#field-configuration_confirmed').getByRole('checkbox')).not.toBeChecked()
      await rows.nth(1).getByLabel('组件槽位').fill(' dimm_a1 ')
      const duplicate = waitForWrite(page, 'PATCH', /\/components\/[^/]+$/)
      await rows.nth(1).getByRole('button', { name: '保存', exact: true }).click()
      expect((await duplicate).status()).toBe(400)
      await rows.nth(1).getByRole('button', { name: '撤销修改' }).click()
      await expect(rows.nth(1).getByLabel('组件槽位')).toHaveValue('')
      await expect(slot).toHaveValue('DIMM_A1')
    }
    if (i === 4) {
      const batchPath = receiptPath + '/items'
      const invalid = await context.request.put('/api/v1' + batchPath, {
        headers: { Origin: baseURL! },
        data: { expected_version: receiptVersion, item_ids: [item.id, item.id], inspector_name: '不可写入' },
      })
      expect(invalid.status()).toBe(400)
      expect(await read(itemPath)).toMatchObject({ inspector_name: '', receipt_version: receiptVersion })
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('button', { name: /批量填写验收信息/ }).click()
      const batch = page.getByRole('dialog', { name: '批量填写验收信息' })
      await batch.getByLabel('现场验收人').fill('王工')
      await batch.getByLabel('验收备注').fill('同批到货')
      const apply = batch.getByRole('button', { name: '应用到 1 台' })
      await expect(apply).toBeInViewport()
      const filled = waitForWrite(page, 'PUT', batchPath)
      await apply.click()
      expect(await readData(await filled)).toMatchObject({ items: [item.id], receipt_version: receiptVersion + 1 })
      await expect(batch).toHaveCount(0)
      await expect(page.getByLabel('现场验收人')).toHaveValue('王工')
      expect(await read(itemPath)).toMatchObject({ inspection_result: 'pending', configuration_confirmed: false, inspection_note: '同批到货' })
      const preserved = await write(batchPath, {
        expected_version: receiptVersion + 1, item_ids: [item.id], inspector_name: '不能覆盖',
      }, 'PUT')
      expect(preserved).toMatchObject({ items: [], receipt_version: receiptVersion + 1 })
      expect(await read(itemPath)).toMatchObject({ inspector_name: '王工' })
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    await choose(page.getByLabel('验收判定 *'), 'pass')
    if (i !== 2) {
      await page.getByRole('button', { name: '库房', exact: true }).click()
      await page.getByRole('option', { name: warehouseName, exact: true }).click()
    }
    await page.locator('#field-configuration_confirmed').getByRole('checkbox').check()
    if (i === 1) {
      await write(receiptPath, { expected_version: receiptVersion, data: { note: '另一会话更新了整单备注' } }, 'PUT')
      const conflict = waitForWrite(page, 'PUT', itemPath)
      await page.getByRole('button', { name: '保存本台信息', exact: true }).click()
      expect((await conflict).status()).toBe(409)
      await page.getByRole('button', { name: '重新加载最新状态', exact: true }).click()
      await expect(page.getByRole('button', { name: '重新加载最新状态', exact: true })).toHaveCount(0)
      await expect(page.getByLabel('验收判定 *').locator('[data-slot="select-value"]')).toHaveText('验收通过 (pass)')
      await expect(page.getByRole('button', { name: '库房', exact: true })).toHaveText(warehouseName)
      await expect(page.locator('#field-configuration_confirmed').getByRole('checkbox')).toBeChecked()
    }
    if (i === 1) {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('button', { name: '保存并验下一台', exact: true }).click()
      await expect(page.getByRole('button', { name: '上传照片', exact: true })).toBeFocused()
      await expect(page.getByRole('button', { name: '现场照片', exact: true })).toBeVisible()
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    const saved = waitForWrite(page, 'PUT', itemPath)
    await page.getByRole('button', { name: '保存本台信息', exact: true }).click()
    await readData(await saved)
    await expect(page.getByRole('button', { name: '上传照片', exact: true })).toBeEnabled()
    const savedPhoto = waitForWrite(page, 'POST', `${itemPath}/photos`)
    await page.locator('#field-photos input[type=file]').setInputFiles({ name: `${serial}.png`, mimeType: 'image/png', buffer: photo })
    await readData(await savedPhoto)
    await expect(page.getByText('现场验收图片凭证 (1 / 20)', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '上传照片', exact: true })).toBeEnabled()
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '整单预检', exact: true }).click()
  const mobileActions = page.locator('[data-receipt-mobile-actions]:visible')
  await expect(mobileActions.getByRole('button', { name: '执行预检' })).toBeInViewport()
  await mobileActions.getByRole('button', { name: '返回本台' }).click()
  await expect(page.getByRole('button', { name: '保存并验下一台' })).toBeInViewport()
  await page.getByRole('button', { name: '整单预检', exact: true }).click()
  await page.getByRole('button', { name: '执行预检', exact: true }).click()
  await expect(page.getByText('预检通过 · 允许提交', { exact: true })).toBeVisible()
  await expect(page.getByText('预计生成组件资产：96 件', { exact: true })).toBeVisible()
  await expect(mobileActions.getByRole('button', { name: '完成整单验收' })).toBeInViewport()
  await expect(mobileActions.getByRole('button', { name: '完成整单验收' })).toBeEnabled()
  expect(await mobileActions.getByRole('button', { name: '完成整单验收' }).evaluate(button => {
    const rect = button.getBoundingClientRect()
    return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  })).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('mobile-review.png') })
  const completed = waitForWrite(page, 'POST', `${receiptPath}/complete`)
  await page.getByRole('button', { name: '完成整单验收', exact: true }).click()
  const completedResponse = await completed
  const result = await readData<ReceiptResult>(completedResponse)
  expect(result).toMatchObject({ accepted_device_count: 6, created_part_count: 96 })
  await expect(page.getByText('验收结果汇总与入库台账', { exact: true })).toBeVisible()

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: '设备工作台', exact: true }).first().click()
  await expect(page).toHaveURL(/\/assets\/servers\//)
  await page.goBack()
  const request = completedResponse.request()
  const key = await request.headerValue('idempotency-key')
  expect(key).toBeTruthy()
  const replay = await write<ReceiptResult>(`${receiptPath}/complete`, request.postDataJSON(), 'POST', key!)
  expect(replay).toMatchObject({ action_id: result.action_id, accepted_device_count: 6, created_part_count: 96 })
  expect(await read(orderPath)).toMatchObject({ state: 'open', accepted_quantity: 6, remaining_quantity: 4 })
  const devices = await read<{ total: number; items: { id: string; serial_number: string }[] }>(`/assets/devices?source_receipt_id=${receiptId}`)
  expect(devices.total).toBe(6)
  const slotted = devices.items.find(d => d.serial_number === `SRV-${suffix}-3`)!
  const slottedPath = `/assets/devices/${slotted.id}`
  expect(await read(slottedPath + '/original-configuration/items')).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ original_slot_key: 'DIMM_A1' })]),
  })
  expect(await read(slottedPath + '/current-configuration/items')).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ slot_key: 'DIMM_A1' })]),
  })
  const baselines = await Promise.all(devices.items.map(device =>
    read<{ component_count: number; photos: { id: string }[] }>(`/assets/devices/${device.id}/original-configuration`)))
  expect(baselines.map(baseline => baseline.component_count)).toEqual(Array(6).fill(16))
  expect(baselines.map(baseline => baseline.photos.length)).toEqual(Array(6).fill(1))
  const installed = await Promise.all(devices.items.map(device =>
    read<{ total: number }>(`/assets/components?current_device_id=${device.id}`)))
  expect(installed.map(components => components.total)).toEqual(Array(6).fill(16))
  await page.getByRole('button', { name: '补录本单 96 件组件序列号' }).click()
  await expect(page).toHaveURL(new RegExp('source_receipt_id=' + receiptId))
  await expect(page.getByText('共 96 条记录', { exact: true })).toBeVisible()
  await choose(page.getByLabel('按本单设备筛选'), devices.items[0].id)
  await page.getByRole('button', { name: '连续补录序列号' }).click()
  const entry = page.getByRole('dialog', { name: '连续补录组件序列号' })
  const serialInput = entry.getByLabel('组件标签序列号')
  await expect(entry.getByText('剩余 16 件')).toBeVisible()
  await expect(entry.getByText('32GB DDR5', { exact: true })).toBeVisible()
  const firstSerial = 'QA-MEM-' + suffix
  await serialInput.fill(firstSerial)
  await serialInput.press('Enter')
  await expect(entry.getByText('剩余 15 件')).toBeVisible()
  await expect(serialInput).toBeFocused()
  const currentCode = await entry.locator('dd').filter({ hasText: /^PART-/ }).innerText()
  await serialInput.fill(firstSerial)
  await serialInput.press('Enter')
  await expect(entry.getByRole('alert')).toBeVisible()
  await expect(serialInput).toHaveValue(firstSerial)
  await expect(entry.getByText(currentCode, { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  const openScan = entry.getByRole('button', { name: '相机扫码' })
  const scanner = page.getByRole('dialog', { name: '扫描序列号' })
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true, value: async () => { throw new DOMException('Denied', 'NotAllowedError') },
    })
  })
  await openScan.click()
  await expect(scanner.getByRole('alert')).toContainText('未获得摄像头权限')
  await scanner.getByRole('button', { name: '返回输入' }).click()
  await expect(serialInput).toHaveValue(firstSerial)

  // Embedded browsers may block module workers. Verify the same local decoder there.
  const worker = await page.evaluateHandle(() => window.Worker)
  try {
    await page.evaluate(() => { Object.defineProperty(window, 'Worker', { value: undefined, configurable: true }) })
    await openScan.click()
    await scanner.getByLabel('拍摄或选择标签照片识别').setInputFiles(await qrLabelPhoto(page, 'PHOTO-SN-42'))
    await expect(serialInput).toHaveValue('PHOTO-SN-42')
  } finally {
    await page.evaluate(value => { Object.defineProperty(window, 'Worker', { value, configurable: true, writable: true }) }, worker)
    await worker.dispose()
  }

  await page.setViewportSize({ width: 1440, height: 900 })
  await openScan.click()
  await scanner.getByLabel('拍摄或选择标签照片识别').setInputFiles(await qrLabelPhoto(page, 'PHOTO-LEFT', 'PHOTO-RIGHT'))
  await expect(scanner.getByText(/识别到 2 个码/)).toBeVisible()
  await scanner.screenshot({ path: testInfo.outputPath('desktop-multiple-labels.png') })
  await expect(page.locator('#continuous-part-sn')).toHaveValue('PHOTO-SN-42')
  await scanner.getByRole('button', { name: /^2 PHOTO-RIGHT/ }).click()
  await expect(serialInput).toHaveValue('PHOTO-RIGHT')

  await page.setViewportSize({ width: 390, height: 844 })
  const rejectedTracks = await installLabelCamera(page, 'https://example.test/product')
  await openScan.click()
  await expect(scanner.getByRole('status')).toContainText('请改扫')
  await scanner.getByRole('button', { name: '返回输入' }).click()
  await expect.poll(() => rejectedTracks.evaluate(tracks => tracks[0]?.readyState)).toBe('ended')
  await expect(serialInput).toHaveValue('PHOTO-RIGHT')

  await installLabelCamera(page, 'https://example.test/product', undefined)
  await openScan.click()
  await expect(scanner.getByText(/识别到 2 个码/)).toBeVisible()
  await scanner.getByRole('button', { name: '重新扫码' }).click()
  await expect(scanner.getByText('实时识别中')).toBeVisible()
  await expect(scanner.getByText(/识别到 2 个码/)).toBeVisible()
  await scanner.screenshot({ path: testInfo.outputPath('mobile-multiple-labels.png') })
  const marker = scanner.getByRole('button', { name: /^选择图中.*OPT-128-B$/ })
  const bounds = await scanner.locator('img').boundingBox()
  const pin = await marker.boundingBox()
  expect((pin!.x + pin!.width / 2 - bounds!.x) / bounds!.width).toBeCloseTo(0.75, 1)
  await expect(scanner.getByRole('button', { name: /^选择图中.*example.test/ })).toBeDisabled()
  await expect(scanner.getByRole('button', { name: /^1 .*example.test/ })).toBeDisabled()
  await expect(scanner.getByText(/请改扫/)).toBeVisible()
  await expect(page.locator('#continuous-part-sn')).toHaveValue('PHOTO-RIGHT')
  await marker.click()
  await expect(serialInput).toHaveValue('OPT-128-B')
  await serialInput.fill('')

  const tracks = await installLabelCamera(page)
  await entry.getByRole('button', { name: '相机扫码' }).click()
  await expect(serialInput).toHaveValue('OPT-128-B')
  await expect.poll(() => tracks.evaluate(list => list[0]?.readyState)).toBe('ended')
  await page.screenshot({ path: testInfo.outputPath('mobile-camera-scan.png') })
  await expect(entry.getByText('剩余 15 件')).toBeVisible()
  await entry.getByRole('button', { name: '保存并继续' }).click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(entry.getByText('剩余 14 件')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('serial-entry.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  const continuous = await installLabelCamera(page, 'P/N: TEST-DDR5', 'S/N: MEM-A-' + suffix)
  await entry.getByRole('button', { name: '连续扫码', exact: true }).click()
  await expect(entry.getByRole('button', { name: /选择图中.*TEST-DDR5/ })).toBeDisabled()
  await entry.getByRole('button', { name: /选择图中.*MEM-A/ }).click()
  await expect(entry.getByText('MEM-A-' + suffix, { exact: true })).toBeVisible()
  await expect(entry.getByRole('switch', { name: '自动保存' })).not.toBeChecked()
  await entry.getByRole('button', { name: '保存并继续' }).click()
  await expect(entry.getByText('剩余 13 件')).toBeVisible()
  await changeCameraLabel(page, continuous, 'SN: mem-a-' + suffix)
  await expect(entry.getByText(/本轮已保存/)).toBeVisible()
  await entry.getByRole('switch', { name: '自动保存' }).click()
  await changeCameraLabel(page, continuous, 'SN: WRONG-01')
  await entry.getByRole('button', { name: '撤销本次' }).click()
  await expect(entry.getByText(/已撤销/)).toBeVisible()
  await expect(entry.getByText('剩余 13 件')).toBeVisible()
  await changeCameraLabel(page, continuous, 'SN: MEM-B-' + suffix)
  await expect(entry.getByRole('button', { name: /立即保存/ })).toBeVisible()
  await entry.screenshot({ path: testInfo.outputPath('continuous-camera.png') })
  await expect(entry.getByText('剩余 12 件')).toBeVisible({ timeout: 8000 })
  await expect(entry.getByText(/本轮已保存/)).toBeVisible()
  await expect(entry.getByText('已保存 4 件', { exact: false })).toContainText('MEM-B-' + suffix)
  expect(await continuous.evaluate(tracks => tracks.map(track => track.readyState))).toEqual(['live'])
  await entry.getByRole('button', { name: '返回手输' }).click()
  await expect.poll(() => continuous.evaluate(tracks => tracks[0].readyState)).toBe('ended')
  await entry.getByRole('button', { name: '结束补录' }).click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByText('共 12 条记录', { exact: true })).toBeVisible()
  await page.goBack()
  await page.getByRole('button', { name: '资产档案', exact: true }).first().click()
  await expect(page.getByText(warehouseName, { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: /到货原始配置/ }).click()
  await expect(page.getByText('到货原始组件基线 (16 件)', { exact: true })).toBeVisible()

  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/assets/servers')
  await installLabelCamera(page, 'SN: ' + slotted.serial_number)
  await page.getByRole('button', { name: '扫码查设备' }).click()
  await expect(page).toHaveURL(new RegExp('/assets/servers/' + slotted.id + '$'))
  const map = page.getByRole('region', { name: '装机槽位' })
  await expect(map.getByText('位置已登记 1 / 16 件')).toBeVisible()
  const memorySlot = map.getByRole('button', { name: /DIMM_A1/ })
  await map.getByRole('button', { name: /PART-/ }).first().click()
  await expect(memorySlot).toHaveAttribute('aria-pressed', 'false')
  await memorySlot.click()
  await expect(memorySlot).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('tab', { name: '硬件变动' }).click()
  const counts = page.getByRole('region', { name: '采购与装机核对' })
  await expect(counts.getByText('16 件', { exact: true })).toHaveCount(4)
  const parts = await read<{items: {slot_key: string | null; part: {internal_code: string; id: string}}[]}>(slottedPath + '/current-configuration/items')
  const traced = parts.items.find(p => p.slot_key === 'DIMM_A1')!.part
  await page.setViewportSize({ width: 390, height: 844 })
  const globalScan = page.getByRole('button', { name: '全局扫码查询' })
  const trace = page.getByRole('dialog', { name: '全局扫码查询' })
  const traceCamera = await installLabelCamera(page, 'https://external.test/invalid', traced.internal_code)
  await globalScan.click()
  await trace.getByRole('button', { name: /选择图中.*PART-/ }).click()
  await expect(trace.getByRole('link', { name: '采购订单' })).toHaveAttribute('href', orderPath)
  await expect(trace.getByRole('link', { name: '到货验收' })).toHaveAttribute('href', receiptPath)
  await expect.poll(() => traceCamera.evaluate(tracks => tracks.every(track => track.readyState === 'ended'))).toBe(true)
  await trace.getByRole('link', { name: '定位装机槽位' }).click()
  await expect(trace).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp('#part-' + traced.id + '$'))
  await expect(memorySlot).toHaveAttribute('aria-pressed', 'true')
  await expect(memorySlot).toBeInViewport()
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
  const work = await read<{number:string}>(workPath)
  await installLabelCamera(page, work.number)
  await globalScan.click()
  await expect(trace.getByRole('link', { name: '工单详情' })).toHaveAttribute('href', workPath)
  await page.keyboard.press('Escape')
  await expect(trace).toHaveCount(0)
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
  // The slot map also shows part codes, independently of table pagination.
  const installedTable = page.getByRole('region', { name: '在位硬件明细' })
  await installedTable.getByRole('button', { name: '20 条/页', exact: true }).click()
  await page.getByRole('menuitem', { name: '10 条/页', exact: true }).click()
  const unitsPath = '/assets/devices/'+devices.items[0].id+'/current-configuration/items'
  const unitPage = (pageNumber:number) => read<{items:{part:{internal_code:string}}[]}>(unitsPath+'?page_size=10&page='+pageNumber)
  const firstCode = (await unitPage(1)).items[0].part.internal_code
  await expect(installedTable.getByText(firstCode,{exact:true})).toBeVisible()
  await installedTable.getByTitle('下一页', {exact:true}).click()
  await expect(installedTable.getByText((await unitPage(2)).items[0].part.internal_code,{exact:true})).toBeVisible()
  await expect(installedTable.getByText(firstCode,{exact:true})).toHaveCount(0)
  await installedTable.getByTitle('上一页', {exact:true}).click()
  await expect(installedTable.getByText(firstCode,{exact:true})).toBeVisible()
  await page.screenshot({path:testInfo.outputPath('operations.png')})
  const count = await write<RecordVersion>('/assets/disk-stocktakes', { warehouse_id: warehouse.id })
  const countPath = '/assets/disk-stocktakes/' + count.id
  await page.goto('/assets/stocktakes/' + count.id)
  await page.setViewportSize({ width: 390, height: 844 })
  const diskLabel = 'PART-COUNT-' + suffix.toUpperCase()
  await installLabelCamera(page, diskLabel)
  await page.getByRole('button', { name: '相机扫码' }).click()
  await expect(page.getByLabel('硬盘 SN 或内部编码')).toHaveValue(diskLabel)
  expect((await read<{ scans: unknown[] }>(countPath)).scans).toHaveLength(0)
  const registered = waitForWrite(page, 'POST', countPath + '/scans')
  await page.getByRole('button', { name: '登记扫码' }).click()
  expect(await readData(await registered)).toMatchObject({ label: diskLabel, status: 'unknown' })

  await page.goto(devicePath + '#ports')
  await page.getByRole('button', { name: '补建预览' }).click()
  const plan = page.getByRole('region', { name: '端口补建预览' })
  await expect(plan.getByText(/原版本没有模板，/)).toBeVisible()
  await expect(plan.getByRole('combobox')).toHaveCount(0)
  await expect(plan.getByRole('button', { name: '补建端口' })).toBeDisabled()

  // A later model release is only a candidate for existing devices.
  const portDraft = await write<RecordVersion>(modelPath + '/revisions', { from_revision_id: configuration.id })
  const portDraftPath = modelPath + '/revisions/' + portDraft.id
  const newConfig = await write<RecordVersion>(portDraftPath, {
    expected_version: portDraft.version,
    data: {
      name: '网管端口', standard_components: [],
      port_templates: [{ name: 'MGMT0', protocol: 'Ethernet', connector: 'RJ45',
        speed_mbps: 1000, channels: [{ number: '0' }] }],
    },
  }, 'PUT')
  await write(portDraftPath + '/publish', { expected_version: newConfig.version })
  const portsPath = '/assets/devices/' + devices.items[0].id + '/ports'
  await plan.getByRole('button', { name: '刷新预览' }).click()
  await expect(page.getByText('暂无有效端口')).toBeVisible()
  await choose(plan.getByRole('combobox'), portDraft.id)
  await expect(plan.getByText('MGMT0', { exact: true })).toBeVisible()
  expect(await read(portsPath)).toEqual([])
  await plan.getByRole('button', { name: '补建端口' }).click()
  const backfill = waitForWrite(page, 'POST', portsPath + '/backfill')
  await page.getByRole('button', { name: '确认补建' }).click()
  expect(await readData(await backfill)).toMatchObject({ created: 1, terminations: 1 })
  await expect(page.getByText('MGMT0', { exact: true })).toBeVisible()
  const createdPorts = await read<{id:string}[]>(portsPath)
  expect(createdPorts).toHaveLength(1)
  await page.goto('/assets/devices/' + devices.items[0].id)
  await page.getByRole('tab', { name: '端口实例' }).click()
  await expect(page.getByText(createdPorts[0].id, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '补建预览' }).click()
  await expect(plan.getByRole('button', { name: '补建端口' })).toBeDisabled()
  expect(await read(portsPath)).toEqual(createdPorts)
  await page.getByRole('link', { name: 'MGMT0' }).click()
  const portURL = '/assets/ports/' + createdPorts[0].id
  await expect(page).toHaveURL(new RegExp(portURL + '$'))
  await expect(page.getByText('尚无记录')).toBeVisible()
  await expect(page.getByText(/^机柜 \/ 库位 · /)).toBeVisible()
  await page.getByRole('link', { name: '全部端口' }).click()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前页' }).click()
  const template = JSON.parse(await readFile(await (await downloaded).path(), 'utf8'))
  const row = template.items.find((r: {port_id:string}) => r.port_id === createdPorts[0].id)
  expect(row).toMatchObject({ expected_version: 0, occupancy: 'unknown' })
  Object.assign(row, { source: '机房巡检', observed_at: new Date(Date.now()-60000).toISOString(),
    mac: '00:11:22:AA:BB:CC', module_sn: 'MOD-'+suffix, link_state: 'down', occupancy: 'occupied', reservation: 'unreserved' })
  await page.getByLabel('端口核对文件').setInputFiles({
    name: 'records.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({items:[row]})),
  })
  const imported = waitForWrite(page, 'POST', '/assets/ports/import')
  await page.getByRole('button', { name: '确认导入' }).click()
  expect(await readData(await imported)).toMatchObject({ imported: 1 })
  const search = page.getByPlaceholder(/搜索设备、端口/)
  const searched = page.waitForResponse(r=>r.url().includes('/assets/ports?')&&r.url().includes('001122aabbcc'))
  await search.fill('001122aabbcc')
  await searched
  await page.getByRole('link', { name: 'MGMT0' }).click()
  await expect(page).toHaveURL(new RegExp(portURL + '$'))
  for(const label of ['机房巡检','离线','已占用','未预占','MOD-'+suffix,'001122AABBCC'])
    await expect(page.getByText(label,{exact:true})).toBeVisible()

  await page.getByRole('link', { name: '端口历史' }).click()
  await expect(page.getByRole('heading', { name: '端口历史' })).toBeVisible()
  const historySearch = page.getByPlaceholder(/搜索设备、端口、WWPN、组件 SN/)
  await expect(historySearch).toHaveValue(createdPorts[0].id)
  await expect(page.getByText('机房巡检 · v1')).toBeVisible()
  await historySearch.fill('MOD-'+suffix)
  await page.getByLabel('回看时间').fill('2010-01-01T00:00')
  await expect(page.getByRole('heading',{name:'未找到符合条件的结果'})).toBeVisible()
  await page.getByRole('button', { name: '全部时间' }).click()
  await expect(page.getByText('机房巡检 · v1')).toBeVisible()
  await page.getByRole('link', { name: '当前台账' }).click()
  await expect(page.getByRole('heading', { name: '端口台账' })).toBeVisible()
})
