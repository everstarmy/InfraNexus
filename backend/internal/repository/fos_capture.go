package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"infranexus/internal/domain"
)

// Only read named GET responses. Never evaluate collector scripts, URLs or session settings.
type fosCapture struct{ files fs.FS }

var fosPath = regexp.MustCompile(`^/rest/running/brocade-[a-z0-9-]+/[a-z0-9-]+$`)

func OpenFOSCapture(files fs.FS, zone *time.Location) (domain.FOSReader, time.Time, error) {
	var meta struct {
		Finished string `json:"finished_at"`
	}
	b, err := fs.ReadFile(files, "device.json")
	if err != nil || json.Unmarshal(b, &meta) != nil || zone == nil {
		return nil, time.Time{}, errors.New("invalid spider capture metadata")
	}
	at, err := time.ParseInLocation("2006-01-02 15:04:05", meta.Finished, zone)
	if err != nil {
		return nil, time.Time{}, errors.New("invalid capture timestamp")
	}
	return &fosCapture{files}, at, nil
}

func (c *fosCapture) ReadFOS(ctx context.Context, endpoint string, fid int) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !fosPath.MatchString(endpoint) || fid < 0 || fid > 128 {
		return nil, errors.New("invalid FOS request")
	}
	file := "GET" + strings.ReplaceAll(endpoint, "/", "_")
	if fid != 0 {
		file += "_vf-id_" + strconv.Itoa(fid)
	}
	file += "_200.json"
	failure := fmt.Errorf("missing or inconsistent FOS response %s", file)
	raw, err := fs.ReadFile(c.files, "raw/"+file)
	if err != nil {
		return nil, failure
	}
	schema, err := fs.ReadFile(c.files, "schema/"+file)
	if err != nil {
		return nil, failure
	}
	var envelope struct {
		Response map[string]json.RawMessage `json:"Response"`
	}
	var spec struct {
		Fields map[string]struct {
			Fields map[string]struct {
				Type  string `json:"type"`
				Count int    `json:"count"`
			} `json:"fields"`
		} `json:"fields"`
	}
	if json.Unmarshal(raw, &envelope) != nil || json.Unmarshal(schema, &spec) != nil {
		return nil, failure
	}
	key := path.Base(endpoint)
	body := envelope.Response[key]
	shape := spec.Fields["Response"].Fields[key]
	if len(body) == 0 {
		return nil, failure
	}
	switch shape.Type {
	case "array":
		var rows []json.RawMessage
		if json.Unmarshal(body, &rows) != nil || rows == nil || len(rows) != shape.Count {
			return nil, failure
		}
	case "object":
		if body[0] != '{' {
			return nil, failure
		}
	default:
		return nil, failure
	}
	return body, nil
}
