package common

import (
	"math"
	"slices"
	"strconv"
	"strings"
)

// IsPDFName distinguishes PDF layout coordinates from spreadsheet cell positions.
func IsPDFName(name string) bool {
	return strings.HasSuffix(strings.ToLower(strings.TrimSpace(name)), ".pdf")
}

// JoinPDFPages formats the normalized pages for a prompt or tool result.
func JoinPDFPages(pages []int, sep string) string {
	labels := make([]string, len(pages))
	for i, page := range pages {
		labels[i] = strconv.Itoa(page)
	}
	return strings.Join(labels, sep)
}

// ExtractPDFPages returns sorted, distinct, one-based file pages. Layout boxes
// take priority over page_num_int, which may be a scalar or an array.
func ExtractPDFPages(positions, pageNums any) []int {
	var pages []int
	add := func(value any) {
		n, ok := ToFloat(value)
		if ok && n > 0 && n <= math.MaxInt32 && n == math.Trunc(n) {
			pages = append(pages, int(n))
		}
	}
	// Each PDF box contains [page, left, right, top, bottom].
	switch rows := positions.(type) {
	case []any:
		for _, raw := range rows {
			if row, ok := raw.([]any); ok && len(row) == 5 {
				add(row[0])
			}
		}
	case [][]int:
		for _, row := range rows {
			if len(row) == 5 {
				add(row[0])
			}
		}
	case [][]int64:
		for _, row := range rows {
			if len(row) == 5 {
				add(row[0])
			}
		}
	case [][]float64:
		for _, row := range rows {
			if len(row) == 5 {
				add(row[0])
			}
		}
	}
	if len(pages) == 0 {
		switch values := pageNums.(type) {
		case []any:
			for _, p := range values {
				add(p)
			}
		case []int:
			for _, p := range values {
				add(p)
			}
		case []int64:
			for _, p := range values {
				add(p)
			}
		case []float64:
			for _, p := range values {
				add(p)
			}
		default:
			add(values)
		}
	}
	slices.Sort(pages)
	return slices.Compact(pages)
}
