import { expect, it } from "vitest"
import { exactDeviceMatches, parseDeviceLabel } from "./device-label"

const origin = "https://inventory.test"
const id = "01a26a0e-95a3-72de-b40a-fdce30ab11ad"

it("只提取本站设备链接的设备 ID，不沿用地址中的筛选或跳转参数", () => {
  expect(parseDeviceLabel(origin + "/assets/servers/" + id + "?q=1#changes", origin)).toEqual({
    id,
  })
  expect(parseDeviceLabel("/assets/fc-switches/" + id, origin)).toEqual({ id })
  for (const prefix of [
    "https://external.test",
    "//external.test",
    "https://inventory.test:8000",
  ]) {
    expect(parseDeviceLabel(prefix + "/assets/devices/" + id, origin)).toBeNull()
  }
  expect(parseDeviceLabel(origin + "/assets/components/" + id, origin)).toBeNull()
  expect(parseDeviceLabel("PN: 123", origin)).toBeNull()
  expect(parseDeviceLabel("S/N： fc-1", origin)).toEqual({ search: "fc-1" })
})

it("忽略大小写进行精确匹配，保留重号供选择", () => {
  const rows = [
    { asset_code: "DEV-1", serial_number: "FC-1" },
    { asset_code: "DEV-2", serial_number: "FC-11" },
    { asset_code: "DEV-3", serial_number: "fc-1" },
  ]
  expect(exactDeviceMatches(rows, "fc-1")).toEqual([rows[0], rows[2]])
  expect(exactDeviceMatches(rows, "DEV-2")).toEqual([rows[1]])
  expect(exactDeviceMatches(rows, "DEV")).toEqual([])
})
