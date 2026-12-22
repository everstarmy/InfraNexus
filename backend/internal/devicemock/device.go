// Package devicemock serves a bounded read-only export over local TLS.
// It never serves arbitrary files, session traces or captured credentials.
package devicemock

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

type Device struct {
	serial, adapter, user, password string
	resources                       map[string][]byte
	fos                             domain.FOSReader
	mu                              sync.Mutex
	sessions                        map[string]time.Time
	requests, logins, logouts       int
}

func (d *Device) Stats() (int, int, int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.requests, d.logins, d.logouts
}

var invalid = errors.New("invalid mock fixture")
var arrayFile = regexp.MustCompile(`^GET_deviceManager_rest_([A-Za-z0-9-]+)_system_200.json$`)
var assoc = regexp.MustCompile(`^GET_(host|lun)_associate_(?:hg|lg)[0-9]+_ASSOCIATEOBJID_([0-9]+)_ASSOCIATEOBJTYPE_([0-9]+)_range_0-10000_200.json$`)

const member = `/[A-Za-z0-9-]+`

var redPath = regexp.MustCompile(`^/redfish/v1/(Systems|Systems/1|Systems/1/(Processors|Memory)(` + member + `)?|Systems/1/Storages(` + member + `(/Volumes(` + member + `)?)?)?|Chassis/1|Chassis/1/(Power|Thermal)|Chassis/1/Drives(` + member + `)?|Chassis/1/NetworkAdapters(` + member + `(/NetworkPorts(` + member + `)?)?)?)$`)

func New(root fs.FS, adapter, user, password string) (*Device, error) {
	if user == "" || password == "" {
		return nil, invalid
	}
	d := &Device{adapter: adapter, user: user, password: password, resources: map[string][]byte{}, sessions: map[string]time.Time{}}
	var err error
	switch adapter {
	case "brocade.fos":
		d.fos, _, err = repository.OpenFOSCapture(root, time.FixedZone("CST", 8*3600))
	case "h3c.redfish":
		files, e := fs.ReadDir(root, "raw")
		if e != nil {
			return nil, invalid
		}
		for _, f := range files {
			name := f.Name()
			if !strings.HasPrefix(name, "GET_redfish_v1_") || !strings.HasSuffix(name, "_200.json") {
				continue
			}
			key := strings.ReplaceAll(strings.TrimSuffix(name[3:], "_200.json"), "_", "/")
			if !redPath.MatchString(key) {
				continue
			}
			if err = d.add(root, "raw/"+name, key); err != nil {
				return nil, err
			}
		}
		if len(d.resources["/redfish/v1/Systems"]) == 0 {
			return nil, invalid
		}
	case "huawei.oceanstor":
		const dir = "core/dorado6000-01/raw/"
		files, e := fs.ReadDir(root, strings.TrimSuffix(dir, "/"))
		if e != nil {
			return nil, invalid
		}
		for _, f := range files {
			if m := arrayFile.FindStringSubmatch(f.Name()); m != nil {
				if d.serial != "" {
					return nil, invalid
				}
				d.serial = m[1]
			}
		}
		if d.serial == "" {
			return nil, invalid
		}
		for _, key := range []string{"system/", "controller", "disk", "fc_port", "storagepool", "lun", "host", "hostgroup", "lungroup", "mappingview", "alarm/currentalarm", "alarm/currentalarm/count"} {
			suffix := strings.ReplaceAll(strings.TrimSuffix(key, "/"), "/", "_")
			if key == "mappingview" {
				suffix += "_range_0-100"
			}
			if err = d.add(root, dir+"GET_deviceManager_rest_"+d.serial+"_"+suffix+"_200.json", key); err != nil {
				return nil, err
			}
		}
		files, e = fs.ReadDir(root, "relationships/raw")
		if e != nil {
			return nil, invalid
		}
		for _, f := range files {
			if m := assoc.FindStringSubmatch(f.Name()); m != nil {
				if err = d.add(root, "relationships/raw/"+f.Name(), m[1]+"/associate/"+m[3]+"/"+m[2]); err != nil {
					return nil, err
				}
			}
		}
	default:
		return nil, invalid
	}
	if err != nil {
		return nil, invalid
	}
	return d, nil
}
func (d *Device) add(root fs.FS, file, key string) error {
	f, err := fs.Stat(root, file)
	if err != nil || !f.Mode().IsRegular() || f.Size() > 16<<20 || d.resources[key] != nil {
		return invalid
	}
	data, err := fs.ReadFile(root, file)
	if err != nil || !json.Valid(data) {
		return invalid
	}
	d.resources[key] = data
	return nil
}

const redSessions = "/redfish/v1/SessionService/Sessions"

func (d *Device) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.TLS == nil {
		w.WriteHeader(403)
		return
	}
	p := r.URL.Path
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	login, logout, header := "/rest/login", "/rest/logout", "Authorization"
	switch d.adapter {
	case "h3c.redfish":
		login, logout, header = redSessions, redSessions+"/", "X-Auth-Token"
	case "huawei.oceanstor":
		login, logout, header = "/deviceManager/rest/xxx/sessions", "/deviceManager/rest/"+d.serial+"/sessions", "iBaseToken"
	}
	if r.Method == "POST" && p == login {
		u, v, _ := r.BasicAuth()
		if d.fos == nil {
			var body struct{ Username, Password string }
			if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body) != nil {
				w.WriteHeader(400)
				return
			}
			u, v = body.Username, body.Password
		}
		if subtle.ConstantTimeCompare([]byte(d.user), []byte(u))&subtle.ConstantTimeCompare([]byte(d.password), []byte(v)) != 1 {
			w.WriteHeader(401)
			return
		}
		token := uuid.NewString()
		if d.fos != nil {
			token = "Custom_Basic " + token
		}
		d.mu.Lock()
		for key, until := range d.sessions {
			if !time.Now().Before(until) {
				delete(d.sessions, key)
			}
		}
		if len(d.sessions) >= 64 {
			d.mu.Unlock()
			w.WriteHeader(429)
			return
		}
		d.sessions[token] = time.Now().Add(5 * time.Minute)
		d.logins++
		d.mu.Unlock()
		if header == "iBaseToken" {
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]int{"code": 0}, "data": map[string]string{"deviceid": d.serial, "iBaseToken": token}})
		} else {
			w.Header().Set(header, token)
			if header == "X-Auth-Token" {
				w.Header().Set("Location", redSessions+"/"+token)
			}
			w.WriteHeader(201)
		}
		return
	}
	token := r.Header.Get(header)
	if header == "X-Auth-Token" {
		logout += token
	}
	d.mu.Lock()
	if !time.Now().Before(d.sessions[token]) {
		d.mu.Unlock()
		w.WriteHeader(401)
		return
	}
	if p == logout && (d.fos != nil && r.Method == "POST" || d.fos == nil && r.Method == "DELETE") {
		delete(d.sessions, token)
		d.logouts++
		d.mu.Unlock()
		w.WriteHeader(204)
		return
	}
	d.requests++
	d.mu.Unlock()
	if r.Method != "GET" {
		w.WriteHeader(405)
		return
	}
	q := r.URL.Query()
	if d.fos != nil {
		switch strings.TrimPrefix(p, "/rest/running/brocade-") {
		case "chassis/chassis", "fabric/fabric-switch", "fibrechannel-logical-switch/fibrechannel-logical-switch", "fibrechannel-switch/fibrechannel-switch", "fru/blade", "fru/fan", "fru/power-supply", "interface/fibrechannel", "interface/fibrechannel-statistics", "logging/error-log", "maps/switch-status-policy-report", "media/media-rdp", "name-server/fibrechannel-name-server", "zone/defined-configuration", "zone/effective-configuration":
		default:
			w.WriteHeader(404)
			return
		}
		fid := 0
		if q.Has("vf-id") {
			n, err := strconv.Atoi(q.Get("vf-id"))
			if err != nil || n < 1 || n > 128 {
				w.WriteHeader(400)
				return
			}
			fid = n
		}
		body, err := d.fos.ReadFOS(r.Context(), p, fid)
		if err != nil {
			w.WriteHeader(404)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Response": map[string]json.RawMessage{path.Base(p): body}})
		return
	}
	if d.serial != "" {
		var ok bool
		p, ok = strings.CutPrefix(p, "/deviceManager/rest/"+d.serial+"/")
		if !ok {
			w.WriteHeader(404)
			return
		}
		if strings.HasSuffix(p, "/associate") {
			if q.Get("range") != "[0-10000]" {
				w.WriteHeader(400)
				return
			}
			p += "/" + q.Get("ASSOCIATEOBJTYPE") + "/" + q.Get("ASSOCIATEOBJID")
		}
		if p == "mappingview" && q.Get("range") != "[0-100]" {
			w.WriteHeader(400)
			return
		}
	}
	data, ok := d.resources[p]
	if !ok {
		w.WriteHeader(404)
		return
	}
	_, _ = w.Write(data)
}
