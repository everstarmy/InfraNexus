import {
  Activity,
  Archive,
  Boxes,
  Building2,
  Cable,
  ClipboardCheck,
  ClipboardList,
  Cpu,
  GitBranch,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  MapPin,
  Network,
  PackageCheck,
  Satellite,
  Server,
  ShieldCheck,
  Users,
  Waypoints,
  type LucideIcon,
} from "lucide-react"
import { deviceAssetViews } from "@/routing/device-asset-views"

export interface NavItem {
  title: string
  url: string
  icon: LucideIcon
  permission: string
  description: string
  children?: NavItem[]
}

export interface NavGroup {
  label: string
  items: NavItem[]
}

export const navGroups: NavGroup[] = [
  {
    label: "工作台",
    items: [
      {
        title: "仪表盘",
        url: "/dashboard",
        icon: LayoutDashboard,
        permission: "dashboard",
        description: "平台运行概览与关键指标",
      },
    ],
  },
  {
    label: "采集管理",
    items: [
      {
        title: "采集运维工作台",
        url: "/collection/overview",
        icon: Activity,
        permission: "collection:overview",
        description: "采集覆盖、任务执行、样本新鲜度与卫星积压",
      },
      {
        title: "通知通道",
        url: "/collection/forward",
        icon: Network,
        permission: "collection:forward",
        description: "通知路由、通道测试与回执核查",
      },
      {
        title: "告警策略",
        url: "/collection/alert-policy",
        icon: ClipboardList,
        permission: "collection:alert-policy",
        description: "平台告警阈值、维护日历与通知升级",
      },
      {
        title: "采集告警",
        url: "/collection/incidents",
        icon: Network,
        permission: "collection:incidents",
        description: "跨来源故障、恢复证据与通知抑制",
      },
      {
        title: "SNMP 接收",
        url: "/collection/snmp",
        icon: Network,
        permission: "collection:snmp",
        description: "Trap、INFORM、MIB 与解析规则",
      },
      {
        title: "Syslog 日志",
        url: "/collection/syslog",
        icon: ClipboardList,
        permission: "collection:syslog",
        description: "日志检索与事件解析",
      },
      {
        title: "卫星运维",
        url: "/collection/operations",
        icon: Satellite,
        permission: "collection:operations",
        description: "节点诊断、分组操作与签名升级",
      },
      {
        title: "卫星节点",
        url: "/collection/satellites",
        icon: Satellite,
        permission: "collection:satellites",
        description: "核验节点申请、授权管理网段、查看心跳与吊销证书",
      },
    ],
  },
  {
    label: "基础设施与资源 (DCIM)",
    items: [
      {
        title: "位置管理",
        url: "/locations/topology",
        icon: MapPin,
        permission: "locations",
        description: "数据中心园区、机房空间拓扑与仓储库位",
        children: [
          {
            title: "空间拓扑与机柜",
            url: "/locations/topology",
            icon: MapPin,
            permission: "locations",
            description: "数据中心、楼层机房树与机柜 U 位立面图",
          },
          {
            title: "备件仓储与暂存",
            url: "/locations/warehouses",
            icon: Archive,
            permission: "locations",
            description: "备件库房、货架库位及下线设备周转点",
          },
        ],
      },
      {
        title: "IP 管理",
        url: "/ipam/subnets",
        icon: Network,
        permission: "ipam",
        description: "VRF 空间、子网 CIDR 与 IP 地址池生命周期",
      },
      {
        title: "制造商与供应商",
        url: "/vendor-management",
        icon: Building2,
        permission: "vendor-management",
        description: "硬件制造商、供应商及联系人档案",
      },
    ],
  },
  {
    label: "硬件模型与资产",
    items: [
      {
        title: "型号管理",
        url: "/model-management/device-models",
        icon: Boxes,
        permission: "model-management",
        description: "组件与设备型号目录及发布版本",
        children: [
          {
            title: "组件型号",
            url: "/model-management/component-models",
            icon: Cpu,
            permission: "model-management:component-models",
            description: "CPU、内存、硬盘等组件型号规格与版本管理",
          },
          {
            title: "设备型号",
            url: "/model-management/device-models",
            icon: Server,
            permission: "model-management:device-models",
            description: "服务器、存储与网络设备型号、标配和兼容清单",
          },
        ],
      },
      {
        title: "采购订单",
        url: "/arrival-orders",
        icon: PackageCheck,
        permission: "arrival-orders",
        description: "采购到货计划、每台计划配置与收货进度",
      },
      {
        title: "到货验收",
        url: "/receipts",
        icon: ClipboardCheck,
        permission: "receipts",
        description: "分批收货核验、图片凭证、预检与入库确认",
      },
      {
        title: "设备工单",
        url: "/work-orders",
        icon: ClipboardList,
        permission: "work-orders:read",
        description: "批量办理设备上架、配置与管理地址变更、维保及下线",
        children: [
          {
            title: "工单列表",
            url: "/work-orders",
            icon: ClipboardList,
            permission: "work-orders:read",
            description: "多任务跨波次编排、审批执行与现场台账核验",
          },
          {
            title: "流程模板",
            url: "/work-orders/workflows",
            icon: GitBranch,
            permission: "work-orders:workflow:read",
            description: "配置 0..N 级审批流、自动流转开关与预置任务蓝图",
          },
        ],
      },
      {
        title: "配线资源",
        url: "/assets/cabling",
        icon: Cable,
        permission: "assets:cabling:read",
        description: "配线架、ODF、跳线、主干和插拔记录",
      },
      {
        title: "实物资产",
        url: "/assets/devices",
        icon: HardDrive,
        permission: "assets",
        description: "已建账设备与逐件组件实物台账",
        children: [
          ...Object.entries(deviceAssetViews).map(([url, view]) => ({
            title: view.title,
            url,
            icon: view.icon,
            permission: view.category ? "assets:devices:read" : "assets:devices",
            description: view.description,
          })),
          {
            title: "端口台账",
            url: "/assets/ports",
            icon: Network,
            permission: "assets:devices:read",
            description: "跨设备查询物理端口、通道标识和最近核对状态",
          },
          {
            title: "组件资产",
            url: "/assets/components",
            icon: Cpu,
            permission: "assets:components",
            description: "逐件组件台账、来源/当前设备关系与序列号补录",
          },
        ],
      },
    ],
  },
  {
    label: "访问控制与组织",
    items: [
      {
        title: "组织架构",
        url: "/users",
        icon: Building2,
        permission: "org",
        description: "人员档案、角色分配与部门树",
        children: [
          {
            title: "用户管理",
            url: "/users",
            icon: Users,
            permission: "users",
            description: "人员档案、角色分配与调岗",
          },
          {
            title: "部门管理",
            url: "/departments",
            icon: Network,
            permission: "departments",
            description: "组织架构树与部门成员",
          },
        ],
      },
      {
        title: "权限中心",
        url: "/roles",
        icon: ShieldCheck,
        permission: "access",
        description: "角色定义、权限分配与授权矩阵",
        children: [
          {
            title: "角色管理",
            url: "/roles",
            icon: ShieldCheck,
            permission: "roles",
            description: "角色定义与授权范围",
          },
          {
            title: "权限清单",
            url: "/permissions",
            icon: KeyRound,
            permission: "permissions",
            description: "菜单、按钮与 API 权限点",
          },
        ],
      },
    ],
  },
  {
    label: "系统配置",
    items: [
      {
        title: "身份源集成",
        url: "/ldap",
        icon: Waypoints,
        permission: "ldap",
        description: "AD / LDAP 企业身份源与组织同步",
      },
    ],
  },
]

export const navItems = navGroups.flatMap((group) =>
  group.items.flatMap((item) => (item.children ? [item, ...item.children] : [item])),
)

export const pageNavItems = navGroups.flatMap((group) =>
  group.items.flatMap((item) => item.children ?? [item]),
)

export function findNavByPath(pathname: string) {
  const cleanPath = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname
  const normalizedPath = cleanPath === "/locations" ? "/locations/topology" : cleanPath

  // 1. Exact child match
  for (const group of navGroups) {
    for (const item of group.items) {
      if (item.children) {
        const exactChild = item.children.find((c) => normalizedPath === c.url)
        if (exactChild) {
          return { group, item: exactChild, parent: item }
        }
      }
    }
  }

  // 2. Exact parent/top-level match
  for (const group of navGroups) {
    for (const item of group.items) {
      if (normalizedPath === item.url) {
        return { group, item }
      }
    }
  }

  // 3. Longest prefix child match
  for (const group of navGroups) {
    for (const item of group.items) {
      if (item.children) {
        const matchingChild = [...item.children]
          .filter((c) => normalizedPath.startsWith(`${c.url}/`))
          .sort((a, b) => b.url.length - a.url.length)[0]
        if (matchingChild) {
          return { group, item: matchingChild, parent: item }
        }
      }
    }
  }

  // 4. Longest prefix top-level match
  for (const group of navGroups) {
    for (const item of group.items) {
      if (normalizedPath.startsWith(`${item.url}/`)) {
        return { group, item }
      }
    }
  }

  return undefined
}

export interface RailDomain {
  id: string
  label: string
  title: string
  icon: LucideIcon
  items: NavItem[]
}

/**
 * INDS · D2 primary rail domains (6 core domains).
 * Derived from navGroups so permissions, routes, and titles stay single-sourced.
 */
export const railDomains: RailDomain[] = [
  {
    id: "overview",
    label: "总览",
    title: "工作台",
    icon: LayoutDashboard,
    items: navGroups[0]?.items ?? [],
  },
  {
    id: "assets",
    label: "资产",
    title: "硬件模型与资产",
    icon: Server,
    items: (navGroups[3]?.items ?? []).filter(
      (item) => item.url !== "/work-orders" && item.url !== "/assets/cabling",
    ),
  },
  {
    id: "network",
    label: "网络",
    title: "机房与网络",
    icon: Network,
    items: [
      ...(navGroups[2]?.items ?? []),
      ...(navGroups[3]?.items ?? []).filter((item) => item.url === "/assets/cabling"),
    ],
  },
  {
    id: "monitor",
    label: "监控",
    title: "采集监控",
    icon: Activity,
    items: navGroups[1]?.items ?? [],
  },
  {
    id: "org",
    label: "组织",
    title: "身份与访问",
    icon: Users,
    items: [
      ...(navGroups[4]?.items ?? []),
      ...(navGroups[5]?.items ?? []),
    ],
  },
  {
    id: "work-orders",
    label: "工单",
    title: "设备工单",
    icon: ClipboardList,
    items: (navGroups[3]?.items ?? []).filter((item) => item.url === "/work-orders"),
  },
]

export function flattenDomainPages(domain: RailDomain): NavItem[] {
  return domain.items.flatMap((item) => (item.children?.length ? item.children : [item]))
}

export function findActivePageUrl(items: NavItem[], pathname: string): string | null {
  const clean = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname
  const normalized = clean === "/locations" ? "/locations/topology": clean
  const allPages = items.flatMap((item) => (item.children?.length ? item.children : [item]))
  const exact = allPages.find((p) => p.url === normalized)
  if (exact) return exact.url
  const prefix = allPages
    .filter((p) => normalized.startsWith(`${p.url}/`))
    .sort((a, b) => b.url.length - a.url.length)[0]
  return prefix?.url ?? null
}

export function findRailDomainByPath(pathname: string): RailDomain | undefined {
  const clean = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname
  const normalized = clean === "/locations" ? "/locations/topology": clean

  // 1. Exact page match
  for (const domain of railDomains) {
    for (const page of flattenDomainPages(domain)) {
      if (normalized === page.url) return domain
    }
  }
  // 2. Longest prefix match across all domains
  let best: { domain: RailDomain; len: number } | undefined
  for (const domain of railDomains) {
    for (const page of flattenDomainPages(domain)) {
      if (normalized.startsWith(`${page.url}/`)) {
        if (!best || page.url.length > best.len) {
          best = { domain, len: page.url.length }
        }
      }
    }
  }
  return best?.domain ?? railDomains[0]
}

