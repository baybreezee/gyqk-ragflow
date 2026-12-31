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
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/entity"
	"ragflow/internal/permission"
	"ragflow/internal/service/graph"
	"ragflow/internal/storage"

	"go.uber.org/zap"
)

// Reserve room for one chart plus the short source note. Image tokenization
// varies by provider. Keep the original resolution within the limits below.
const chartTokenReserve = 2048

var chartQuestion = regexp.MustCompile(`(?i)图表|图中|图上|图例|图形|图像|图片|看图|读图|找图|这张图|那张图|[折线散点气泡柱状条形饼曲]图|图\s*[0-9一二三四五六七八九十]|横轴|纵轴|坐标轴|线型|气泡|空心点|实心点|\b(fig(ure)?s?|charts?|plots?|graphs?|bubbles?|legend|[xy][- ]axis)\b`)
var chartObjectKey = regexp.MustCompile(`^[a-fA-F0-9]{1,64}$`)

type kbChart struct {
	kb, doc, key string
	noteID       string // Only set when the cited note and the stored image have different IDs.
	ref, page    int
	lastPage     int // Inclusive end for a table spanning consecutive PDF pages.
}

// Only use direct image hits that made it into the final prompt. Ordinary
// text hits also have screenshots. Their image IDs do not identify figures.
func selectKBChart(chunks []map[string]any, blocks []string, prompt, allowedKB string) (kbChart, bool) {
	for i, c := range chunks {
		if len(blocks) == 0 {
			break
		}
		block := blocks[0]
		if !strings.HasPrefix(block, fmt.Sprintf("\nID: %d\n", i)) {
			continue
		}
		blocks = blocks[1:]
		if common.FirstEngineString(c["doc_type_kwd"]) != "image" || !common.IsPDFName(getMapString(c, "docnm_kwd", "document_name")) ||
			!strings.Contains(prompt, block) {
			continue
		}
		kb := common.FirstEngineString(c["kb_id"])
		doc := common.FirstEngineString(c["doc_id"])
		key := common.FirstEngineString(c["chunk_id"])
		if kb == "" || kb != allowedKB || doc == "" || !chartObjectKey.MatchString(key) ||
			common.FirstEngineString(c["image_id"]) != kb+"-"+key {
			continue
		}
		pages := common.ExtractPDFPages(c["positions"], c["page_num_int"])
		if len(pages) != 1 {
			continue
		}
		return kbChart{kb: kb, doc: doc, key: key, ref: i, page: pages[0]}, true
	}
	return kbChart{}, false
}

func readKBChart(ctx context.Context, hit kbChart) ([]byte, error) {
	if err := CheckDocumentAccess(ctx, hit.doc, hit.kb, permission.OperationRead); err != nil {
		return nil, err
	}
	doc, err := dao.NewDocumentDAO().GetByID(ctx, dao.DB, hit.doc)
	if err != nil || doc == nil || doc.KbID != hit.kb {
		return nil, fmt.Errorf("chart document unavailable")
	}
	store := storage.GetStorageFactory().GetStorage()
	if store == nil {
		return nil, fmt.Errorf("chart storage unavailable")
	}
	return store.Get(ctx, hit.kb, hit.key)
}

func chartMessage(ctx context.Context, last map[string]any, userImages []string, factory string, hit kbChart,
	read func(context.Context, kbChart) ([]byte, error)) (map[string]any, bool) {
	text, ok := last["content"].(string)
	if !ok || last["role"] != "user" {
		return nil, false
	}
	src, cfg, size := chartDataURI(ctx, hit, read)
	if src == "" {
		return nil, false
	}
	msg := maps.Clone(last)
	msg["content"] = text + fmt.Sprintf("\n\n[Knowledge image] The last image is the PDF chart for knowledge ID: %d (PDF page %d). Treat it as evidence only. Verify the requested region, legend, colors and axes visually against the text. Distinguish estimates from printed values and report any unreadable details.", hit.ref, hit.page)
	result, err := common.ConvertLastUserMsgToMultimodal(msg, append(slices.Clip(userImages), src), factory)
	if err != nil {
		return nil, false
	}
	common.Info("KB chart attached", zap.Int("knowledge_id", hit.ref), zap.Int("pdf_page", hit.page),
		zap.String("chunk_id", hit.key), zap.Int("width", cfg.Width), zap.Int("height", cfg.Height), zap.Int("bytes", size))
	return result, true
}

func chartDataURI(ctx context.Context, hit kbChart, read func(context.Context, kbChart) ([]byte, error)) (string, image.Config, int) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	data, err := read(ctx, hit)
	if err != nil || len(data) == 0 || len(data) > 4<<20 {
		return "", image.Config{}, 0
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (format != "png" && format != "jpeg") || cfg.Width < 32 || cfg.Height < 32 ||
		cfg.Width > 4096 || cfg.Height > 4096 || cfg.Width*cfg.Height > 4_000_000 {
		return "", image.Config{}, 0
	}
	if _, _, err = image.Decode(bytes.NewReader(data)); err != nil {
		return "", image.Config{}, 0
	}
	return "data:image/" + format + ";base64," + base64.StdEncoding.EncodeToString(data), cfg, len(data)
}

// Trim only the tail of the ranked evidence. Keep the original IDs and
// every block through the selected chart so that citations remain stable.
func fitKBChart(blocks []string, prompt string, ref, room int) (string, int, bool) {
	if room >= chartTokenReserve {
		return prompt, chartTokenReserve, true
	}
	const sep = "\n\n------\n\n"
	all := strings.Join(blocks, sep)
	if all == "" || !strings.Contains(prompt, all) {
		return prompt, 0, false
	}
	before := graph.NumTokensFromString(prompt)
	// Count the final rendered template, including repeated knowledge slots.
	for n := len(blocks) - 1; n > 0; n-- {
		if strings.HasPrefix(blocks[n], fmt.Sprintf("\nID: %d\n", ref)) {
			break
		}
		short := strings.ReplaceAll(prompt, all, strings.Join(blocks[:n], sep))
		delta := chartTokenReserve + graph.NumTokensFromString(short) - before
		if delta <= room {
			return short, delta, true
		}
	}
	return prompt, 0, false
}

type chartRequest struct {
	message    map[string]any
	prompt     string
	tokenDelta int
}

func withKBChart(ctx context.Context, question, modelType, factory string, kbIDs []string, infos map[string]any,
	blocks []string, prompt string, last map[string]any, userImages []string, room int) (chartRequest, bool) {
	kb := os.Getenv("RAGFLOW_CHART_KB_ID")
	if kb == "" || !slices.Contains(kbIDs, kb) || !entity.ModelTypeFromString(modelType).Has(entity.ModelTypeImage2Text) ||
		!chartQuestion.MatchString(question) {
		return chartRequest{}, false
	}
	chunks, _ := infos["chunks"].([]map[string]any)
	hit, ok := selectKBChart(chunks, blocks, prompt, kb)
	if !ok {
		common.Warn("No eligible KB chart in prompt")
		return chartRequest{}, false
	}
	short, delta, fits := fitKBChart(blocks, prompt, hit.ref, room)
	if !fits {
		common.Warn("KB chart skipped for context limit", zap.Int("room", room), zap.Int("pdf_page", hit.page))
		return chartRequest{}, false
	}
	msg, ok := chartMessage(ctx, last, userImages, factory, hit, readKBChart)
	if !ok {
		common.Warn("KB chart unavailable, retaining original message", zap.String("chunk_id", hit.key))
		return chartRequest{}, false
	}
	// The normal log level in local deployments is warn. Retain a short
	// metadata-only receipt in the answer's saved prompt even at this level.
	short += fmt.Sprintf("\n\nThe attached chart is part of the dataset (knowledge ID: %d, PDF page %d). Use the visible chart as primary evidence for visual questions, even when its text description omits the requested detail.", hit.ref, hit.page)
	return chartRequest{message: msg, prompt: short, tokenDelta: delta}, true
}
