package brocade

import "testing"

func TestRedfishSessionLocation(t *testing.T) {
	const base = "https://192.0.2.20:443"
	const path = redfishSessions + "/test-1"
	for _, v := range []string{path, base + path, "https://192.0.2.20" + path} {
		if sessionLocation(base, v) != path {
			t.Fatal("valid session path rejected")
		}
	}
	for _, v := range []string{"", "https://192.0.2.20:8443" + path, "http://192.0.2.20:443" + path, "https://other.invalid" + path, "//other.invalid" + path, path + "/..", redfishSessions + "/.", path + "?other=1", path + "#fragment", redfishSessions + "/%2e%2e", "/redfish/v1/Systems/1"} {
		if sessionLocation(base, v) != "" {
			t.Fatal("unsafe session path accepted")
		}
	}
}
