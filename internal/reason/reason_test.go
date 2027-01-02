package reason

import "testing"

func TestOnlyTheCodeIsKept(t *testing.T) {
	for words, want := range map[string]string{
		"rate-limited: alice@example.com sends too much": "rate-limited",
		"auth-required: ":             "auth-required",
		"alice":                       "no code",
		"Alice Smith: blocked":        "no code",
		"failed to read for alice: x": "no code",
		"":                            "no code",
	} {
		if got := Code(words); got != want {
			t.Errorf("Code(%q) = %q, want %q", words, got, want)
		}
	}
	for body, want := range map[string]string{
		`{"code":"quota_exceeded","message":"alice@example.com is full"}`: "quota_exceeded",
		`{"code":"Alice is full"}`:                                        "no code",
		`{"error":"blocked: alice"}`:                                      "blocked",
		`{"error":"alice"}`:                                               "no code",
		`no-room: alice is full`:                                          "no-room",
		`alice`:                                                           "no code",
		`{"code":5}`:                                                      "no code",
	} {
		if got := Body([]byte(body)); got != want {
			t.Errorf("Body(%q) = %q, want %q", body, got, want)
		}
	}
}
