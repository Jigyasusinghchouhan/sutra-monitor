package main

import (
	"math"
	"strconv"
	"strings"
)

var suffixes = map[string]float64{
	"n": 1e-9, "u": 1e-6, "m": 1e-3,
	"k": 1e3, "M": 1e6, "G": 1e9, "T": 1e12, "P": 1e15, "E": 1e18,
	"Ki": 1 << 10, "Mi": 1 << 20, "Gi": 1 << 30, "Ti": 1 << 40, "Pi": 1 << 50, "Ei": 1 << 60,
}

// parseQuantity converts a Kubernetes resource quantity ("100m", "2", "128Mi", "1e3", "1.5Gi") to its base-unit value.
func parseQuantity(q string) (float64, bool) {
	q = strings.TrimSpace(q)
	if q == "" {
		return 0, false
	}
	if v, err := strconv.ParseFloat(q, 64); err == nil { // plain number or exponent form
		return v, true
	}
	for _, n := range []int{2, 1} {
		if len(q) > n {
			if mult, ok := suffixes[q[len(q)-n:]]; ok {
				if v, err := strconv.ParseFloat(q[:len(q)-n], 64); err == nil {
					return v * mult, true
				}
			}
		}
	}
	return 0, false
}

func cpuMillis(q string) int64 {
	v, ok := parseQuantity(q)
	if !ok {
		return 0
	}
	return int64(math.Round(v * 1000))
}

func memMiB(q string) int64 {
	v, ok := parseQuantity(q)
	if !ok {
		return 0
	}
	return int64(v / (1 << 20))
}

func countOf(q string) int64 {
	v, _ := parseQuantity(q)
	return int64(v)
}
