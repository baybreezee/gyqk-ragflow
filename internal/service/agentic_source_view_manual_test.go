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

//go:build manual

package service_test

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"ragflow/internal/agent/runtime"
	"ragflow/internal/agentic_rag"
	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/engine"
	"ragflow/internal/engine/kvrocks"
	"ragflow/internal/entity/models"
	"ragflow/internal/permission"
	"ragflow/internal/server"
	"ragflow/internal/server/bootstrap"
	"ragflow/internal/service"
	"ragflow/internal/storage"
	"ragflow/internal/tokenizer"
	"ragflow/internal/utility"
)

// Read-only against the dialog's corpus. Uses the real chat model and normal
// toolset, without creating a conversation or preselecting a document/ref.
func TestAgenticSourceViewDialog(t *testing.T) {
	dialog := os.Getenv("VIEW_TEST_DIALOG")
	if dialog == "" || os.Getenv("RAGFLOW_AGENTIC_VIEW_SOURCE") != "1" {
		t.Skip("set VIEW_TEST_DIALOG and enable view_source")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 180*time.Second)
	defer cancel()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatalf("setup or request failed: %T", err)
		}
	}
	common.InitLogger("error", common.FileOutput{}, "")
	must(server.Init(""))
	must(dao.InitDB())
	must(models.InitProviderManager(utility.ConfDir() + "/models"))
	must(engine.InitDocEngine(ctx))
	must(storage.Init(ctx))
	defer storage.CloseStorage()
	must(kvrocks.Init(ctx))
	closeTokenizer, err := bootstrap.InitializeAgentTokenizer()
	must(err)
	defer closeTokenizer()
	chat, err := dao.NewChatDAO().GetByID(ctx, dao.DB, dialog)
	must(err)
	if chat == nil || chat.UserID == "" || len(chat.KBIDs) != 1 || chat.KBIDs[0] != os.Getenv("RAGFLOW_CHART_KB_ID") {
		t.Fatal("wrong dialog scope")
	}
	ctx = permission.WithIdentity(ctx, chat.UserID, chat.TenantID)
	bootstrap.InitializeRetrievalServices(service.NewMetadataService(), nil, service.NewModelFactory())
	runtime.SetGrepService(&viewGrep{runtime.GetGrepService().(*agentic_rag.GrepAdapter), t})
	runtime.SetBm25Service(&viewLexical{runtime.GetBm25Service(), t})
	q := "找出 AI 暴露低于 2% 的气泡主要是什么颜色，对应哪个英文教育组？横轴第四个刻度是多少？再查找同篇论文 Table 1 中这个教育组的基准 AI 暴露值。"
	out, err := service.NewChatPipelineService().AsyncChat(ctx, chat, []map[string]any{{"role": "user", "content": q}}, true, map[string]any{"reasoning": 5, "internet": false, "quote": true})
	must(err)
	var final service.AsyncChatResult
	for r := range out {
		if r.Final {
			final = r
		}
	}
	answer := service.ExtractVisibleAnswer(final.Answer)
	t.Logf("receipt=%.180s elapsed=%.1fs", final.Prompt, final.ElapsedMs/1000)
	if final.Usage != nil {
		for _, u := range final.Usage.LLMTurns {
			t.Logf("phase=%s tokens=%d", u.Phase, u.TotalTokens)
		}
	}
	if len(answer) < 500 && !strings.Contains(answer, "**ERROR**") && !strings.Contains(answer, "<think>") {
		t.Logf("answer=%s", strings.Join(strings.Fields(answer), " "))
	}
	chunks, _ := final.Reference["chunks"].([]map[string]any)
	pages := map[int]bool{}
	for _, c := range chunks {
		if c["document_name"] != "acemoglu-2024.pdf" || common.FirstEngineString(c["image_id"]) == "" {
			continue
		}
		for _, p := range common.ExtractPDFPages(c["positions"], nil) {
			pages[p] = true
		}
	}
	t.Logf("cited pages=%v", pages)
	if !strings.Contains(final.Prompt, "Agentic view_source:") || !strings.Contains(final.Prompt, "pdf_page=39") || strings.HasSuffix(final.Prompt, "follow_up=") || !pages[39] || !pages[41] || !strings.Contains(answer, "绿") || !strings.Contains(strings.ToLower(answer), "less than high school") || !strings.Contains(answer, "23.7") || !strings.Contains(answer, "0.0318") {
		t.Fatal("incomplete chart-first lookup")
	}
}

type viewGrep struct {
	*agentic_rag.GrepAdapter
	t *testing.T
}
type viewLexical struct {
	runtime.Bm25Service
	t *testing.T
}

func traceViewSearch(ctx context.Context, t *testing.T, q string) {
	if u := tokenizer.GetRunUsage(ctx); u != nil {
		for _, c := range u.CallSnapshot() {
			if c.Phase == "view_source" {
				t.Logf("post-image query uses legend=%t", strings.Contains(strings.ToLower(q), "less than high school"))
				return
			}
		}
	}
}
func (g *viewGrep) Grep(ctx context.Context, r runtime.GrepRequest) ([]runtime.RetrievalChunk, error) {
	traceViewSearch(ctx, g.t, r.Pattern)
	return g.GrepAdapter.Grep(ctx, r)
}
func (g *viewLexical) SearchBm25(ctx context.Context, r runtime.Bm25Request) ([]runtime.RetrievalChunk, error) {
	traceViewSearch(ctx, g.t, strings.Join(r.Queries, " "))
	return g.Bm25Service.SearchBm25(ctx, r)
}
