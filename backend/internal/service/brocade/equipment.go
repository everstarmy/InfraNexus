package brocade

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"regexp"
	"strings"
	"time"

	"infranexus/internal/domain"
	"infranexus/internal/service/expansion"
)

const redfishSessions = "/redfish/v1/SessionService/Sessions"

var sessionPath = regexp.MustCompile(`^/redfish/v1/SessionService/Sessions/[a-zA-Z0-9_.-]{1,160}$`)
var deviceID = regexp.MustCompile(`^[a-zA-Z0-9-]{1,128}$`)

func sessionLocation(base, location string) string {
	u, err := url.Parse(location)
	if err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.RawPath != "" || !sessionPath.MatchString(u.Path) || strings.HasSuffix(u.Path, "/.") || strings.HasSuffix(u.Path, "/..") {
		return ""
	}
	if u.Host != "" || u.Scheme != "" {
		// A device may omit the default HTTPS port in an absolute Location.
		origin, err := url.Parse(base)
		if err != nil || u.Scheme != "https" || origin.Scheme != "https" || u.Hostname() != origin.Hostname() ||
			strings.HasSuffix(u.Host, ":") || httpsPort(u) != httpsPort(origin) {
			return ""
		}
	}
	return u.Path
}

func httpsPort(u *url.URL) string {
	if port := u.Port(); port != "" {
		return port
	}
	return "443"
}

func (s *session) jsonCall(ctx context.Context, method, path, header string, body []byte) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, s.base+path, bytes.NewReader(body))
	if err != nil {
		s.failure = domain.PollForbidden
		return nil, expansion.ErrCapture
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if s.token != "" {
		req.Header.Set(header, s.token)
	}
	return s.do(req)
}

func (s *session) body(resp *http.Response) ([]byte, error) {
	defer resp.Body.Close()
	const limit = 16 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		s.failure = domain.PollNetwork
		return nil, expansion.ErrCapture
	}
	if len(data) > limit || !json.Valid(data) {
		s.failure = domain.PollParse
		return nil, expansion.ErrCapture
	}
	return data, nil
}

func (d *live) collectEquipment(ctx, parent context.Context, t domain.PollTarget, s *session, cred domain.AccessSecret) domain.PollResult {
	login, header := redfishSessions, "X-Auth-Token"
	auth := map[string]string{"UserName": cred.Username, "Password": cred.Value}
	array := t.Device.Adapter == expansion.OceanStor
	if array {
		login = "/deviceManager/rest/xxx/sessions"
		header = "iBaseToken"
		auth = map[string]string{"username": cred.Username, "password": cred.Value, "scope": "0"}
	}
	// Cookies are scoped to this attempt and never reused for another address.
	s.client.Jar, _ = cookiejar.New(nil)
	data, err := json.Marshal(auth)
	if err != nil {
		return domain.PollResult{Failure: domain.PollAuth}
	}
	failed := func() domain.PollResult { return domain.PollResult{Failure: s.failure, RetryAfter: s.wait} }
	resp, err := s.jsonCall(ctx, http.MethodPost, login, header, data)
	if err != nil {
		return failed()
	}
	var logout, id string
	if array {
		body, e := s.body(resp)
		if e != nil {
			return failed()
		}
		var reply struct {
			Data  struct{ DeviceID, IBaseToken string }
			Error struct{ Code *int }
		}
		if json.Unmarshal(body, &reply) != nil || reply.Error.Code == nil {
			return domain.PollResult{Failure: domain.PollParse}
		}
		if *reply.Error.Code != 0 {
			return domain.PollResult{Failure: domain.PollAuth}
		}
		id = reply.Data.DeviceID
		if !deviceID.MatchString(id) {
			return domain.PollResult{Failure: domain.PollIdentity}
		}
		logout = "/deviceManager/rest/" + id + "/sessions"
		s.token = reply.Data.IBaseToken
	} else {
		resp.Body.Close()
		logout = sessionLocation(s.base, resp.Header.Get("Location"))
		s.token = resp.Header.Get(header)
	}
	if s.token == "" || strings.ContainsAny(s.token, "\r\n") || logout == "" {
		return domain.PollResult{Failure: domain.PollAuth}
	}
	defer func() {
		end, cancel := context.WithTimeout(parent, 2*time.Second)
		defer cancel()
		r, e := s.jsonCall(end, http.MethodDelete, logout, header, nil)
		if e == nil {
			r.Body.Close()
		} else {
			d.log.WarnContext(parent, "Device session cleanup failed", "event", "collection.logout_failed", "endpoint_id", t.Device.EndpointID)
		}
	}()
	if array && id != t.Serial {
		return domain.PollResult{Failure: domain.PollIdentity}
	}
	cache := map[string][]byte{}
	total := 0
	result := expansion.CollectHTTPS(ctx, t, func(path string, dst any) error {
		raw, ok := cache[path]
		if !ok {
			resp, err := s.jsonCall(ctx, http.MethodGet, path, header, nil)
			if err != nil {
				return err
			}
			raw, err = s.body(resp)
			if err != nil {
				return err
			}
			total += len(raw)
			if total > 64<<20 {
				return expansion.ErrCapture
			}
			cache[path] = raw
		}
		if json.Unmarshal(raw, dst) != nil {
			return expansion.ErrCapture
		}
		return nil
	})
	if s.failure != domain.PollOK {
		return failed()
	}
	return result
}
