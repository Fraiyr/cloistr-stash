// Package reason takes from another server's words the part that is safe to log.
// The rest may hold a person's name or a file's, and nobody can tell which.
package reason

import (
	"encoding/json"
	"regexp"
	"strings"
)

// A code as relays (NIP-01: "rate-limited: ...") and file servers send them.
var code = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,39}$`)

// Code is the machine-readable part before the colon, or "no code".
func Code(words string) string {
	head, _, colon := strings.Cut(words, ":")
	// Without a colon a single word is words, not a code.
	if !colon || !code.MatchString(head) {
		return "no code"
	}
	return head
}

// Body is the code in an error answer, JSON or plain, or "no code".
func Body(body []byte) string {
	var answer struct {
		Code  string `json:"code"`
		Error string `json:"error"`
	}
	if json.Unmarshal(body, &answer) != nil {
		return Code(string(body))
	}
	if code.MatchString(answer.Code) {
		return answer.Code
	}
	return Code(answer.Error)
}
