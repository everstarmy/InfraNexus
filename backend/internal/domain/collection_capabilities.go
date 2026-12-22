package domain

// NativeCapability is used both before granting a satellite job and by
// the HTTPS executor. A model association alone cannot add a capability.
func NativeCapability(d CollectionDevice, c Capability) bool {
	if d.CredentialKind != "password" {
		return false
	}
	switch d.Adapter {
	case "brocade.fos":
		if d.Category != "fc_switch" {
			return false
		}
	case "huawei.oceanstor":
		if d.Category != "storage" {
			return false
		}
	case "h3c.redfish":
		if d.Category != "server" || c == Alerts {
			return false
		}
	default:
		return false
	}
	return c == Probe || c == Configuration || c == Health || c == Performance || c == Alerts
}
