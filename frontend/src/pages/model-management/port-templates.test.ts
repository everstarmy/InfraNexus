import { describe, expect, it } from "vitest"
import { parsePorts, portError } from "./port-templates"

const port = {
  name: "QSFP0",
  protocol: "FC",
  connector: "QSFP",
  speed_mbps: 32000,
  channels: ["48", "49", "50", "51"].map((number) => ({ number })),
}

describe("端口模板", () => {
  it("保留通道顺序，未知 Index 不推算", () => {
    expect(parsePorts(JSON.stringify([port]))).toEqual([port])
    expect(portError([port], 1)).toBeNull()
    expect(portError([port], 4)).toMatch(/物理端口/)
    expect(portError([], 4)).toBeNull()
  })
  it("显式 Index 0 与未知分开，跨端口去重", () => {
    const one = { ...port, channels: [{ number: "0", index: 0 }] }
    expect(portError([one])).toBeNull()
    expect(
      portError([one, { ...port, name: "P2", channels: [{ number: "1", index: 0 }] }]),
    ).toMatch(/Index/)
    expect(portError([port, { ...port, name: "p1" }])).toMatch(/编号/)
    expect(portError([port, { ...port, name: "qsfp0" }])).toMatch(/名称/)
  })
  it.each([
    null,
    {},
    { ...port, speed_mbps: 0 },
    { ...port, name: " A" },
    { ...port, connector: "插".repeat(22) },
    { ...port, channels: [] },
    { ...port, channels: [{ number: "0", index: -1 }] },
    { ...port, channels: [{ number: 1 }] },
    { ...port, wwpn: "runtime" },
    { ...port, channels: [{ number: "0", online: true }] },
  ])("拒绝无效或混入运行字段的导入 %#", (row) => {
    expect(() => parsePorts(JSON.stringify([row]))).toThrow()
  })
})
