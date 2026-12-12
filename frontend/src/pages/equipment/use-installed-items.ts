import { useQuery } from "@tanstack/react-query"
import { fetchAllPages } from "@/lib/fetch-all-pages"
import { queryKeys } from "@/lib/query-keys"
import { assetsService } from "@/services/assets"
import type { Device } from "./equipment-data"

export function useInstalledItems(device: Device) {
  const params = { page_size: 100, expected_configuration_version: device.configuration_version }
  return useQuery({
    queryKey: queryKeys.assetDeviceCurrentItems(device.id, { ...params, all: true }),
    queryFn: ({ signal }) =>
      fetchAllPages((page) =>
        assetsService.listCurrentConfigurationItems(device.id, { ...params, page }, signal),
      ),
  })
}
