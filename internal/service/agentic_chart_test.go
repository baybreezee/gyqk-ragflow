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
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"ragflow/internal/agentic_rag"
	"ragflow/internal/entity"
	"ragflow/internal/entity/models"
	"ragflow/internal/storage"
	"ragflow/internal/tokenizer"
)

func testChartRow() map[string]any {
	return map[string]any{"kb_id": []any{"kb"}, "id": "ff", "doc_id": "doc", "docnm_kwd": "source.pdf", "doc_type_kwd": "image", "img_id": "kb-ff", "position_int": []any{[]any{39., 0., 160., 0., 90.}}, "content_with_weight": "Figure 1, green on left"}
}

func TestAgenticChartScope(t *testing.T) {
	row := testChartRow()
	wrong := maps.Clone(row)
	wrong["id"] = "aa"
	wrong["img_id"] = "kb-aa"
	for _, kind := range []string{"image", "table"} {
		row["doc_type_kwd"] = kind
		hit, _, ok := citedAgenticChart(t.Context(), "kb", []string{"ff", "aa"}, []string{"aa", "ff"}, []map[string]any{wrong, row})
		if !ok || hit.ref != 1 || hit.key != "ff" || hit.page != 39 {
			t.Fatalf("wrong %s %+v", kind, hit)
		}
	}
	for field, v := range map[string]any{"doc_type_kwd": "text", "docnm_kwd": "x.txt", "img_id": "kb-aa", "kb_id": "other", "position_int": [][]int{{1, 2, 3, 4, 5}, {2, 3, 4, 5, 6}}, "id": "aa", "doc_id": ""} {
		bad := maps.Clone(row)
		bad[field] = v
		if _, _, ok := citedAgenticChart(t.Context(), "kb", []string{"ff"}, []string{"ff"}, []map[string]any{bad}); ok {
			t.Fatalf("accepted %s", field)
		}
	}
	t.Setenv("RAGFLOW_CHART_KB_ID", "kb")
	vision := models.NewChatModelWithInfo(nil, nil, nil, &models.ModelInfo{ModelTypes: []string{entity.ModelTypeImage2Text.String()}}, "")
	if agenticChartKB("读表格", []string{"kb"}, vision, nil) != "kb" || agenticChartKB("总结", []string{"kb"}, vision, nil) != "" ||
		agenticChartKB("读图", []string{"other"}, vision, nil) != "" || agenticChartKB("读图", []string{"kb"}, &models.ChatModel{}, nil) != "" {
		t.Fatal("visual request gating")
	}
}

func TestAgenticChartWire(t *testing.T) {
	pushServiceDB(t, setupServiceTestDB(t))
	ctx := tokenizer.WithRunUsage(serviceTestContext(t, "user-1", "user-1"))
	insertTestKB(t, "kb", "user-1", 1, 1, 1)
	insertTestDoc(t, "doc", "kb", 1, 1)
	store := storage.NewMemoryStorage()
	factory := storage.GetStorageFactory()
	old := factory.GetStorage()
	factory.SetStorage(store)
	t.Cleanup(func() { factory.SetStorage(old) })
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 160, 90))); err != nil {
		t.Fatal(err)
	}
	if err := store.Put(ctx, "kb", "ff", buf.Bytes()); err != nil {
		t.Fatal(err)
	}
	registry := agentic_rag.NewEvidenceRegistry()
	registry.Stamp("aa")
	registry.Stamp("ff")
	fetch := func(_ context.Context, kbs, ids []string) []map[string]any {
		if !slices.Equal(kbs, []string{"kb"}) || !slices.Equal(ids, []string{"ff"}) {
			t.Fatal("not restricted to cited KB evidence")
		}
		return []map[string]any{testChartRow()}
	}
	const draft = "uncertain [ID:1]"
	const verified = "source.pdf page 39, green [ID:1]"
	for _, answer := range []string{verified, "green [ID:0]", "no citation", "wrong [ID:1][ID:222]"} {
		api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var req struct {
				Messages []struct{ Content json.RawMessage }
				Stream   bool
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Messages) != 2 || req.Stream {
				t.Error("expected single review")
				return
			}
			var parts []struct {
				Type, Text string
				Image      struct{ URL string } `json:"image_url"`
			}
			if err := json.Unmarshal(req.Messages[1].Content, &parts); err != nil || len(parts) != 2 || !strings.Contains(parts[0].Text, "PDF page 39 [ID:1]") || !strings.Contains(parts[0].Text, "green on left") || !strings.Contains(parts[0].Text, draft) ||
				parts[1].Type != "image_url" || parts[1].Image.URL != "data:image/png;base64,"+base64.StdEncoding.EncodeToString(buf.Bytes()) {
				t.Error("missing text, citation or original PNG")
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"choices":[{"message":{"role":"assistant","content":%q},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}`, answer)
		}))
		driver := models.NewOpenAIAPICompatibleModel(map[string]string{"default": api.URL}, models.URLSuffix{Chat: "chat/completions"})
		m := models.NewChatModelWithInfo(driver, new("model"), &models.APIConfig{ApiKey: new("test-key")}, &models.ModelInfo{ContextLength: 8192, ModelTypes: []string{"image2text"}}, "")
		got, receipt := verifyAgenticChart(ctx, "kb", "看图", draft, registry, m, &models.ChatConfig{}, fetch)
		api.Close()
		if answer == verified {
			if got != verified || !strings.Contains(receipt, "result=verified") || strings.Contains(receipt, "base64") {
				t.Fatalf("answer=%q %s", got, receipt)
			}
		} else if got != draft || !strings.Contains(receipt, "invalid_revision") {
			t.Fatalf("citation protection failed: %s", receipt)
		}
		got, receipt = verifyAgenticChart(t.Context(), "kb", "看图", draft, registry, m, &models.ChatConfig{}, fetch)
		if got != draft || !strings.Contains(receipt, "access denied") {
			t.Fatalf("unexpected unauthorized read: %s", receipt)
		}
	}
	calls := tokenizer.GetRunUsage(ctx).CallSnapshot()
	if len(calls) != 4 || calls[0].Phase != "chart_review" || calls[0].TotalTokens != 25 {
		t.Fatalf("missing review usage: %+v", calls)
	}
}
