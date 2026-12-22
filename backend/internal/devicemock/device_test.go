package devicemock

import (
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestMockSession(t *testing.T) {
	d, err := New(fstest.MapFS{"raw/GET_redfish_v1_Systems_200.json": &fstest.MapFile{Data: []byte(`{"Members":[]}`)}}, "h3c.redfish", "user", "test-only")
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, path, body, token string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, "https://localhost"+path, strings.NewReader(body))
		r.Header.Set("X-Auth-Token", token)
		w := httptest.NewRecorder()
		d.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatal(method, w.Code, "want", want)
		}
		return w.Header().Get("X-Auth-Token")
	}
	const systems = "/redfish/v1/Systems"
	call("GET", systems, "", "", 401)
	call("POST", redSessions, `{"UserName":"user","Password":"wrong"}`, "", 401)
	token := call("POST", redSessions, `{"UserName":"user","Password":"test-only"}`, "", 201)
	call("GET", systems, "", token, 200)
	call("GET", "/raw/requests.json", "", token, 404)
	call("PATCH", systems, "", token, 405)
	call("DELETE", redSessions+"/"+token, "", token, 204)
	call("GET", systems, "", token, 401)
}
