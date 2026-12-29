package agentic_rag

import (
	"strings"
	"testing"
)

func TestPDFPagesInSearchAndDeepRead(t *testing.T) {
	for _, tc := range []struct {
		name, file string
		pos, nums  any
		want       string
	}{
		{"figure", "a.pdf", nil, []any{16.0, 16.0, 16.0}, ` page_num="16"`},
		{"cross page", "a.PDF", []any{[]any{17.0, 1, 2, 3, 4}, []any{16.0, 1, 2, 3, 4}}, 5, ` page_num="16" page_nums="16,17"`},
		{"fallback", "a.pdf", [][]int{{0, 1, 2, 3, 4}}, []int{17, 16, 16}, ` page_num="16" page_nums="16,17"`},
		{"scalar", "a.pdf", nil, 3, ` page_num="3"`},
		{"missing", "a.pdf", nil, []any{nil, 0, -1, 1.5}, ""},
		{"spreadsheet", "a.xlsx", [][]int{{10, 1, 2, 3, 4}}, 2, ` page_num="2"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			chunks := translateGrepChunks([]map[string]any{{
				"id": "a", "doc_id": "doc", "docnm_kwd": tc.file, "content_with_weight": "Figure 4",
				"position_int": tc.pos, "page_num_int": tc.nums,
			}})
			hits := []snippetHit{{chunk: chunks[0], snippet: "Figure 4"}}
			for _, out := range []string{
				formatLocateResultsXML(t.Context(), "grep_chunks", "figure", hits),
				renderChunksXML(t.Context(), "doc", chunks, "", ""),
			} {
				if !strings.Contains(out, `doc_id="doc"`+tc.want+` chunk_index=`) {
					t.Errorf("unexpected page attributes: %s", out)
				}
			}
		})
	}
}
