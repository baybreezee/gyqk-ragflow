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
	"image"
	"image/png"
	"maps"
	"strings"
	"testing"

	"ragflow/internal/entity"
	"ragflow/internal/storage"
)

func TestKBChartSelection(t *testing.T) {
	svc := &ChatPipelineService{}
	c := map[string]any{"doc_type_kwd": "image", "content_with_weight": "bubble chart", "docnm_kwd": "paper.pdf", "doc_id": "doc", "kb_id": "kb", "chunk_id": "ff", "image_id": "kb-ff", "positions": [][]int{{39, 0, 1, 0, 1}}}
	text := maps.Clone(c)
	text["doc_type_kwd"] = "text"
	chunks := []map[string]any{text, {}, c}
	blocks := svc.kbPrompt(map[string]any{"chunks": chunks}, 8000)
	prompt := strings.Join(blocks, "\n")
	got, ok := selectKBChart(chunks, blocks, prompt, "kb")
	if !ok || got.page != 39 || got.ref != 2 || got.key != "ff" {
		t.Fatalf("hit=%+v", got)
	}
	for _, tc := range []struct {
		name, key string
		value     any
	}{
		{"text", "doc_type_kwd", "text"}, {"external", "image_id", "https://example.org/img"},
		{"wrong image", "image_id", "kb-aa"}, {"wrong dataset", "kb_id", "kb2"},
		{"unknown document", "doc_id", ""}, {"ambiguous page", "positions", [][]int{{39, 0, 1, 0, 1}, {40, 0, 1, 0, 1}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bad := maps.Clone(c)
			bad[tc.key] = tc.value
			if _, ok := selectKBChart([]map[string]any{text, {}, bad}, blocks, prompt, "kb"); ok {
				t.Fatal("invalid hit selected")
			}
		})
	}
	if _, ok := selectKBChart(chunks, blocks, blocks[0], "kb"); ok {
		t.Fatal("truncated hit selected")
	}
	if _, ok := selectKBChart(chunks, blocks[:1], prompt, "kb"); ok {
		t.Fatal("omitted hit selected")
	}
	if chartQuestion.MatchString("作者如何解释工资差异？") || !chartQuestion.MatchString("彩色气泡图左下角是什么颜色？") || !chartQuestion.MatchString("Read Figure 4") {
		t.Fatal("chart intent")
	}
}

func TestKBChartMessage(t *testing.T) {
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 120, 80))); err != nil {
		t.Fatal(err)
	}
	src := "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
	user := "data:image/png;base64,AA=="
	msg := map[string]any{"role": "user", "content": "Read the chart"}
	hit := kbChart{ref: 1, page: 39}
	read := func(ctx context.Context, c kbChart) ([]byte, error) {
		if _, ok := ctx.Deadline(); !ok || c != hit {
			t.Fatal("unbounded or incorrect read")
		}
		return buf.Bytes(), nil
	}
	got, ok := chartMessage(t.Context(), msg, []string{user}, "openai", hit, read)
	if !ok || msg["content"] != "Read the chart" {
		t.Fatal("missing chart or mutated history")
	}
	items := (&ChatPipelineService{}).buildChatMessages("system", []map[string]any{got})
	wire, err := json.Marshal(items[1].Content)
	if err != nil {
		t.Fatal(err)
	}
	var parts []struct {
		Type, Text string
		Image      struct{ URL string } `json:"image_url"`
	}
	if err := json.Unmarshal(wire, &parts); err != nil {
		t.Fatal(err)
	}
	if len(parts) != 3 || !strings.Contains(parts[0].Text, "ID: 1 (PDF page 39)") || parts[1].Image.URL != user || parts[2].Type != "image_url" || parts[2].Image.URL != src {
		t.Fatal("lost source, file order or PNG content")
	}
	buf.Truncate(40)
	if _, ok := chartMessage(t.Context(), msg, nil, "openai", hit, read); ok {
		t.Fatal("accepted damaged image")
	}
}

func TestKBChartAccessAndVision(t *testing.T) {
	pushServiceDB(t, setupServiceTestDB(t))
	ctx := serviceTestContext(t, "user-1", "user-1")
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
	t.Setenv("RAGFLOW_CHART_KB_ID", "kb")
	info := map[string]any{"chunks": []map[string]any{{"doc_type_kwd": "image", "content_with_weight": "Figure 1", "docnm_kwd": "chart.pdf", "doc_id": "doc", "kb_id": "kb", "chunk_id": "ff", "image_id": "kb-ff", "page_num_int": 39}}}
	blocks := (&ChatPipelineService{}).kbPrompt(info, 8000)
	run := func(ctx context.Context, model, q string, room int) bool {
		_, ok := withKBChart(ctx, q, model, "openai", []string{"kb"}, info, blocks, blocks[0], map[string]any{"role": "user", "content": q}, nil, room)
		return ok
	}
	vision := entity.ModelTypeImage2Text.String()
	if !run(ctx, vision, "看图", 8000) {
		t.Fatal("vision request did not receive authorized chart")
	}
	if run(t.Context(), vision, "看图", 8000) || run(ctx, "chat", "看图", 8000) || run(ctx, vision, "看图", 500) || run(ctx, vision, "概述论文", 8000) {
		t.Fatal("unexpected chart disclosure")
	}
	t.Setenv("RAGFLOW_CHART_KB_ID", "")
	if run(ctx, vision, "看图", 8000) {
		t.Fatal("disabled feature attached image")
	}
}

func TestKBChartBudget(t *testing.T) {
	blocks := []string{"\nID: 0\nNotes", "\nID: 1\nFigure 1", "\nID: 2\n" + strings.Repeat(" unrelated", 2500)}
	prompt := "rules\n" + strings.Join(blocks, "\n\n------\n\n") + "\nend"
	short, delta, ok := fitKBChart(blocks, prompt, 1, 77)
	if !ok || delta > 77 || strings.Contains(short, "unrelated") || !strings.Contains(short, "ID: 1\nFigure 1") || !strings.HasSuffix(short, "\nend") {
		t.Fatal("failed to keep instructions and chart under budget")
	}
	if got, _, ok := fitKBChart(blocks, prompt, 2, 77); ok || got != prompt {
		t.Fatal("dropped target source")
	}
}
