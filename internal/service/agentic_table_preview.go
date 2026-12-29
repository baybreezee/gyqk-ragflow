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
	"context"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"go.uber.org/zap"
	"ragflow/internal/agent/runtime"
	"ragflow/internal/agentic_rag"
	"ragflow/internal/common"
	"ragflow/internal/engine"
	enginetypes "ragflow/internal/engine/types"
	"ragflow/internal/storage"
)

var agenticReferenceFields = []string{"content_with_weight", "docnm_kwd", "doc_id", "kb_id", "img_id", "position_int", "doc_type_kwd", "page_num_int", "chunk_order_int", "available_int"}

const tableNotePrefix = "- Visual Type: "

var tableNoteHeader = regexp.MustCompile(`(?i)\btables?\b`)

type tableLocation struct {
	doc   string
	order int
}

func tableSlot(kb string, row map[string]any) (tableLocation, bool) {
	doc := common.FirstEngineString(row["doc_id"])
	n, ok := runtime.NumberFromMap(row, "chunk_order_int")
	return tableLocation{doc, int(n)}, ok && n >= 0 && n == float64(int(n)) &&
		doc != "" && common.FirstEngineString(row["kb_id"]) == kb &&
		runtime.IntFromMap(row, "available_int") == 1 &&
		common.IsPDFName(common.FirstEngineString(row["docnm_kwd"]))
}

func precedingTable(kb string, note map[string]any) (tableLocation, bool) {
	slot, ok := tableSlot(kb, note)
	text := common.FirstEngineString(note["content_with_weight"])
	header, _, _ := strings.Cut(text, "\n")
	slot.order--
	return slot, ok && slot.order >= 0 && common.FirstEngineString(note["doc_type_kwd"]) == "text" &&
		common.FirstEngineString(note["img_id"]) == "" &&
		len(common.ExtractPDFPages(note["position_int"], note["page_num_int"])) == 0 &&
		strings.HasPrefix(header, tableNotePrefix) && tableNoteHeader.MatchString(header)
}

// The chunker folds the start of the following VLM note into the end of a
// table. Require that entire suffix, not a similar title or a nearby page.
func matchesTablePreview(note, table map[string]any) bool {
	if common.FirstEngineString(note["docnm_kwd"]) != common.FirstEngineString(table["docnm_kwd"]) ||
		common.FirstEngineString(table["doc_type_kwd"]) != "table" {
		return false
	}
	id := common.FirstEngineString(table["id"])
	kb := common.FirstEngineString(table["kb_id"])
	pages := common.ExtractPDFPages(table["position_int"], nil)
	nums := common.ExtractPDFPages(nil, table["page_num_int"])
	if !chartObjectKey.MatchString(id) || common.FirstEngineString(table["img_id"]) != kb+"-"+id ||
		len(pages) != 1 || (len(nums) > 0 && !slices.Equal(nums, pages)) {
		return false
	}
	body := common.FirstEngineString(table["content_with_weight"])
	i := strings.LastIndex(body, tableNotePrefix)
	return i >= 0 && utf8.RuneCountInString(body[i:]) >= 256 &&
		strings.HasPrefix(common.FirstEngineString(note["content_with_weight"]), body[i:])
}

// Keep the cited text and numbering; only the display payload gains a preview.
func attachTablePreviews(ctx context.Context, datasets []string, rows, formatted []map[string]any) {
	kb := os.Getenv("RAGFLOW_CHART_KB_ID")
	if kb == "" || !slices.Contains(datasets, kb) {
		return
	}
	for i, table := range resolveTableSources(ctx, kb, rows) {
		formatted[i]["source_table_id"] = common.FirstEngineString(table["id"])
		formatted[i]["image_id"] = table["img_id"]
		formatted[i]["positions"] = table["position_int"]
	}
}

// Resolve by input index, without modifying the retrieved rows or registering
// new evidence. Both model reads and display use the same strict checks.
func resolveTableSources(ctx context.Context, kb string, rows []map[string]any) map[int]map[string]any {
	if kb == "" || kb != os.Getenv("RAGFLOW_CHART_KB_ID") {
		return nil
	}
	notes := make(map[tableLocation][]int)
	var docs []string
	var orders []any
	for i, row := range rows {
		if slot, ok := precedingTable(kb, row); ok {
			notes[slot] = append(notes[slot], i)
			docs = append(docs, slot.doc)
			orders = append(orders, slot.order)
		}
	}
	if len(notes) == 0 || len(notes) > 32 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	ds := []string{kb}
	allowed, err := ListReadableDocumentIDs(ctx, ds, docs)
	if err != nil || len(allowed) == 0 {
		return nil
	}
	de := engine.Get()
	store := storage.GetStorageFactory().GetStorage()
	if de == nil || store == nil {
		return nil
	}
	// The query returns a superset of (document, ordinal) pairs. Match the
	// exact pair below and reject truncated or ambiguous results.
	const limit = 128
	res, err := de.Search(ctx, &enginetypes.SearchRequest{
		IndexNames: agentic_rag.IndexNamesFor(ctx, ds), KbIDs: ds,
		Filter:       map[string]any{"doc_id": allowed, "chunk_order_int": orders, "available_int": 1},
		SelectFields: agenticReferenceFields, Limit: limit,
	})
	if err != nil || res == nil || len(res.Chunks) >= limit || res.Total > int64(len(res.Chunks)) {
		return nil
	}
	tables := uniqueTableSlots(kb, res.Chunks)
	linked := make(map[int]map[string]any)
	for slot, indexes := range notes {
		table := tables[slot]
		if table == nil || len(indexes) != 1 || !slices.Contains(allowed, slot.doc) {
			continue
		}
		i := indexes[0]
		if !matchesTablePreview(rows[i], table) {
			continue
		}
		id := common.FirstEngineString(table["id"])
		if !store.ObjExist(ctx, kb, id) {
			continue
		}
		linked[i] = table
	}
	common.InfoCtx(ctx, "agentic table sources", zap.Int("notes", len(notes)), zap.Int("linked", len(linked)))
	return linked
}

func uniqueTableSlots(kb string, rows []map[string]any) map[tableLocation]map[string]any {
	out := make(map[tableLocation]map[string]any)
	for _, row := range rows {
		slot, ok := tableSlot(kb, row)
		if !ok {
			continue
		}
		if _, seen := out[slot]; seen {
			out[slot] = nil
		} else {
			out[slot] = row
		}
	}
	return out
}
