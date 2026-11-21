import type { Envelope, PageData } from "@/services/types"

export async function fetchAllPages<T>(load: (page: number) => Promise<Envelope<PageData<T>>>): Promise<T[]> {
  const { data: first } = await load(1)
  if (first.page_size === 0) return first.items
  const remaining = Math.max(0, Math.ceil(first.total / first.page_size) - 1)
  const pages = await Promise.all(Array.from({ length: remaining }, (_, index) => load(index + 2)))
  return first.items.concat(...pages.map(({ data }) => data.items))
}
