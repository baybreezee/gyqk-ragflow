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
	"fmt"
	"image"
	"image/png"
	"slices"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"

	"ragflow/internal/agentic_rag"
	"ragflow/internal/tokenizer"
)

func TestAgenticSourceGate(t *testing.T) {
	t.Setenv("RAGFLOW_AGENTIC_VIEW_SOURCE", "1")
	for q, want := range map[string]bool{
		"找出最低气泡对应哪个组，再查同篇论文 Table 1":                             true,
		"Read the legend and find that group's entry in Table 1": true,
		"气泡主要是什么颜色？":                                             false,
		"查表 1 的基准值":                                              false,
		"同篇文章的结论是什么？":                                            false,
	} {
		if sourceLookupEnabled(q) != want {
			t.Errorf("bad gate %q", q)
		}
	}
	t.Setenv("RAGFLOW_AGENTIC_VIEW_SOURCE", "0")
	if sourceLookupEnabled("看图再查表 1") {
		t.Error("disabled tool enabled")
	}
}

func TestAgenticSourceScope(t *testing.T) {
	for _, tc := range []struct {
		name, args string
		docs       []string
		field      string
		value      any
	}{
		{"empty", "{}", nil, "", nil}, {"negative", `{"ref":-1}`, nil, "", nil}, {"absent", `{"ref":1}`, nil, "", nil},
		{"no docs", `{"ref":0}`, []string{}, "", nil}, {"other doc", `{"ref":0}`, []string{"other"}, "", nil},
		{"other dataset", `{"ref":0}`, nil, "kb_id", "other"}, {"disabled", `{"ref":0}`, nil, "available_int", 0},
		{"text", `{"ref":0}`, nil, "doc_type_kwd", "text"}, {"wrong resource", `{"ref":0}`, nil, "img_id", "kb-aa"},
		{"multi-page", `{"ref":0}`, nil, "position_int", [][]int{{1, 1, 2, 3, 4}, {2, 1, 2, 3, 4}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reg := agentic_rag.NewEvidenceRegistry()
			reg.Stamp("ff")
			v := newAgenticSourceView("kb", tc.docs, reg)
			v.fetch = func(context.Context, []string, []string) []map[string]any {
				r := testChartRow()
				r["available_int"] = 1
				r[tc.field] = tc.value
				return []map[string]any{r}
			}
			v.read = func(context.Context, kbChart) ([]byte, error) { t.Fatal("read out of scope"); return nil, nil }
			_, _ = v.InvokableRun(t.Context(), tc.args)
			if v.notice != "" || v.receipt("[ID:0]") != "" {
				t.Fatal("unexpected image receipt")
			}
		})
	}
}

func TestAgenticSourceTransport(t *testing.T) {
	ctx := t.Context()
	reg := agentic_rag.NewEvidenceRegistry()
	reg.Stamp("aa")
	reg.Stamp("ff")
	v := newAgenticSourceView("kb", []string{"doc"}, reg)
	v.fetch = func(_ context.Context, ds, ids []string) []map[string]any {
		if !slices.Equal(ds, []string{"kb"}) || !slices.Equal(ids, []string{"ff"}) {
			t.Fatal("not scoped to original evidence")
		}
		r := testChartRow()
		r["available_int"] = 1
		return []map[string]any{r}
	}
	reads := 0
	v.read = func(_ context.Context, h kbChart) ([]byte, error) {
		reads++
		if h.ref != 1 || h.page != 39 {
			t.Fatalf("unexpected hit %v", h)
		}
		if reads == 1 {
			return nil, fmt.Errorf("access denied")
		}
		var buf bytes.Buffer
		err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 64, 64)))
		return buf.Bytes(), err
	}
	invoke := func() string {
		result, err := v.InvokableRun(ctx, `{"ref":1}`)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	if strings.Contains(invoke(), "[ID:") {
		t.Fatal("ignored failed read")
	}
	reply := invoke()
	if strings.Contains(reply, "base64") || !strings.Contains(reply, "[ID:1]") || invoke() == reply || reads != 2 {
		t.Fatal("tool leaked or repeated image")
	}
	if v.receipt("[ID:1]") != "" {
		t.Fatal("read alone is not delivery")
	}
	input := []*schema.Message{schema.ToolMessage(reply, "a", schema.WithToolName("view_source")), schema.ToolMessage("other", "b")}
	run, out := v.prepare(ctx, input)
	if tokenizer.UsagePhase(run) != "view_source" || len(out) != 3 || out[2].Role != schema.User || len(out[2].UserInputMultiContent) != 2 || *out[2].UserInputMultiContent[1].Image.URL != v.uri || len(input[0].UserInputMultiContent) > 0 {
		t.Fatal("bad evidence boundary")
	}
	next := append(input, schema.AssistantMessage("", nil), schema.ToolMessage("lookup", "c", schema.WithToolName("grep_chunks")))
	_, out = v.prepare(ctx, next)
	if len(out) != len(next) || v.uri != "" || !strings.Contains(v.receipt("result [ID:1]"), "follow_up=grep_chunks") || v.receipt("[ID:0]") != "" {
		t.Fatal("replayed image or lost fallback")
	}
}
