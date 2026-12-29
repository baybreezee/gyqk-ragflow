//
//  Copyright 2026 The InfiniFlow Authors. All Rights Reserved.
//
//  Licensed under the Apache License, Version 2.0 (the "License");
//  you may not use this file except in compliance with the License.
//  You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
//  Unless required by applicable law or agreed to in writing, software
//  distributed under the License is distributed on an "AS IS" BASIS,
//  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//  See the License for the specific language governing permissions and
//  limitations under the License.
//

package service

import (
	"maps"
	"strings"
	"testing"

	"ragflow/internal/agentic_rag"
)

func TestAgenticTablePreview(t *testing.T) {
	const kb = "kb"
	prefix := "- Visual Type: Numerical table\n- Title: "
	overlap := prefix + strings.Repeat("列", 256-len(prefix))
	note := map[string]any{"id": "abcd", "kb_id": kb, "doc_id": "doc", "docnm_kwd": "a.pdf", "doc_type_kwd": "text", "chunk_order_int": 110.0, "available_int": 1, "content_with_weight": overlap + " more rows"}
	table := map[string]any{"id": "cafe", "kb_id": kb, "doc_id": "doc", "docnm_kwd": "a.pdf", "doc_type_kwd": "table", "chunk_order_int": 109, "available_int": 1, "content_with_weight": "<table/>\n" + overlap, "img_id": "kb-cafe", "position_int": [][]int{{41, 1, 2, 3, 4}}, "page_num_int": []int{41, 41}}
	matches := func(n map[string]any, rows ...map[string]any) bool {
		slot, ok := precedingTable(kb, n)
		row := uniqueTableSlots(kb, rows)[slot]
		return ok && row != nil && matchesTablePreview(n, row)
	}
	if !matches(note, table) || matches(note, table, table) {
		t.Fatal("expected only an unambiguous match")
	}
	for key, value := range map[string]any{
		"doc_id": "other", "docnm_kwd": "b.pdf", "kb_id": "other", "chunk_order_int": 108,
		"available_int": 0, "doc_type_kwd": "image", "img_id": "kb-bad", "page_num_int": []int{41, 42},
		"position_int":        [][]int{{41, 1, 2, 3, 4}, {42, 1, 2, 3, 4}},
		"content_with_weight": strings.TrimSuffix(overlap, "列"),
	} {
		bad := maps.Clone(table)
		bad[key] = value
		if matches(note, bad) {
			t.Errorf("accepted table %s", key)
		}
	}
	for key, value := range map[string]any{
		"img_id": "existing", "available_int": 0, "page_num_int": 30, "chunk_order_int": nil, "doc_type_kwd": "table",
		"content_with_weight": overlap[:len(prefix)] + "值" + strings.TrimPrefix(overlap, prefix),
	} {
		bad := maps.Clone(note)
		bad[key] = value
		if matches(bad, table) {
			t.Errorf("accepted note %s", key)
		}
	}
	bad := maps.Clone(table)
	bad["content_with_weight"] = overlap + "X"
	if matches(note, bad) {
		t.Fatal("accepted mismatch after the first 256 characters")
	}
}

func TestAgenticTableNoteIdentity(t *testing.T) {
	reg := agentic_rag.NewEvidenceRegistry()
	reg.Stamp("cafe")
	reg.Stamp("abcd")
	note := map[string]any{"id": "abcd", "doc_id": "doc", "doc_type_kwd": "text", "content_with_weight": "original cited note"}
	table := testChartRow()
	table["doc_type_kwd"], table["id"], table["img_id"] = "table", "cafe", "kb-cafe"
	hit, evidence, ok := chartFromEvidence("kb", "abcd", reg.IDs(), note, table)
	if !ok || hit.key != "cafe" || hit.noteID != "abcd" || hit.ref != 1 || !strings.Contains(evidence, "[ID:1]\nSource text: original cited note") {
		t.Fatalf("lost original note or storage key: %+v %s", hit, evidence)
	}
	v := newAgenticSourceView("kb", nil, reg)
	v.hit, v.sent = hit, true
	if v.receipt("result [ID:0]") != "" || !strings.Contains(v.receipt("result [ID:1]"), "chunk_id=cafe note_id=abcd") {
		t.Fatal("expected receipt only for the cited note")
	}
	for field, bad := range map[string]any{"doc_id": "other", "kb_id": "other", "img_id": "kb-ff", "id": "abcd"} {
		invalid := maps.Clone(table)
		invalid[field] = bad
		if _, _, ok := chartFromEvidence("kb", "abcd", reg.IDs(), note, invalid); ok {
			t.Errorf("accepted invalid %s", field)
		}
	}
}
