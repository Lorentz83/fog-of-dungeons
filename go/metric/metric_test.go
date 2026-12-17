package metric

import (
	"slices"
	"strings"
	"testing"
)

func TestInt(t *testing.T) {
	m := NewInt("/test/int")
	m.Add(2)
	m.Add(3)

	if got := m.String(); got != "/test/int: 5" {
		t.Errorf("String() = %q, want %q", got, "/test/int: 5")
	}
}

func TestIntAddNegative(t *testing.T) {
	m := NewInt("/test/negative")
	m.Add(5)
	m.Add(-2)

	if got := m.String(); got != "/test/negative: 3" {
		t.Errorf("String() = %q, want %q", got, "/test/negative: 3")
	}
}

func TestSummary(t *testing.T) {
	// Register out of order: the summary must list them sorted by name.
	zzz := NewInt("/test/zzz")
	aaa := NewInt("/test/aaa")
	zzz.Add(1)
	aaa.Add(1)

	lines := Summary()

	// The system metrics are always present.
	if !slices.ContainsFunc(lines, func(l string) bool { return strings.HasPrefix(l, "/system/go_version: ") }) {
		t.Error("summary does not contain the go version system metric")
	}

	index := func(name string) int {
		return slices.IndexFunc(lines, func(l string) bool { return strings.HasPrefix(l, name+": ") })
	}

	ia, iz := index("/test/aaa"), index("/test/zzz")
	if ia < 0 || iz < 0 {
		t.Fatalf("summary does not contain the registered metrics:\n%s", strings.Join(lines, "\n"))
	}
	if ia > iz {
		t.Errorf("metrics are not sorted by name: %q comes after %q", "/test/zzz", "/test/aaa")
	}

	if got := lines[iz]; got != "/test/zzz: 1" {
		t.Errorf("metric line = %q, want %q", got, "/test/zzz: 1")
	}
}
