// Package expansion validates offline evidence. It registers no live drivers.
package expansion

import (
	"errors"
	"strings"

	"github.com/google/uuid"
)

var ErrIdentity = errors.New("incomplete or ambiguous equipment identity")

func validID(id string) bool {
	return id != "" && strings.TrimSpace(id) == id && !strings.ContainsAny(id, "\x00\r\n")
}

// ArrayScope is the approved system and its controller-to-asset bindings.
// Management addresses never participate in device identity.
type ArrayScope struct {
	System      string
	Controllers map[string]uuid.UUID
}

// Resolve checks a full system inventory independently on each path, including
// after failover. A partial list cannot establish a new binding or a deletion.
func (a ArrayScope) Resolve(system string, controllers []string) ([]uuid.UUID, error) {
	if !validID(system) || a.System != system || len(controllers) == 0 || len(controllers) != len(a.Controllers) {
		return nil, ErrIdentity
	}
	ids := make([]uuid.UUID, 0, len(controllers))
	seen := map[uuid.UUID]bool{}
	for _, key := range controllers {
		id := a.Controllers[key]
		if !validID(key) || id == uuid.Nil || seen[id] {
			return nil, ErrIdentity
		}
		seen[id] = true
		ids = append(ids, id)
	}
	return ids, nil
}
