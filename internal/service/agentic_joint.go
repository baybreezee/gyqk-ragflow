package service

import (
	"context"
	"fmt"
	"github.com/cloudwego/eino/schema"
	"ragflow/internal/common"
	"ragflow/internal/service/graph"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const maxReviewImages = 4

var jointVisualQuestion = regexp.MustCompile("(?i)比较|对比|对照|分别|联合|跨页|续表|多图|[两二三四多]张|图.{0,40}表|compare|across|versus|figures|tables")

// Never infer continuity by proximity alone. Only accept an indexed table
// whose layout and page metadata independently agree on a bounded span.
func validTableSpan(pages, nums []int) bool {
	if len(pages) == 1 {
		return len(nums) == 0 || slices.Equal(pages, nums)
	}
	return len(pages) >= 2 && len(pages) <= maxReviewImages && pages[len(pages)-1]-pages[0] == len(pages)-1 && slices.Equal(pages, nums)
}
func validVisualNote(kb string, row map[string]any) bool {
	id := common.FirstEngineString(row["id"])
	img := common.FirstEngineString(row["img_id"])
	pages := common.ExtractPDFPages(row["position_int"], nil)
	nums := common.ExtractPDFPages(nil, row["page_num_int"])
	if img == "" {
		return len(pages) == 0 && len(nums) == 0
	}
	// A figure caption can carry a screenshot of nearby text. Require its own
	// correct key and matching page before replacing the preview.
	return chartObjectKey.MatchString(id) && img == kb+"-"+id && len(pages) == 1 && slices.Equal(pages, nums)
}
func notePagesAgree(note map[string]any, pages []int) bool {
	p := common.ExtractPDFPages(note["position_int"], note["page_num_int"])
	return len(p) == 0 || slices.Equal(p, pages)
}
func (h kbChart) pageLabel() string {
	if h.lastPage > h.page {
		return fmt.Sprintf("%d-%d", h.page, h.lastPage)
	}
	return strconv.Itoa(h.page)
}

// Attach cited originals together, never a blind scan of neighboring pages.
// A multi-page group is atomic. A partial group must not be described as complete.
func reviewImages(ctx context.Context, request string, candidates []visualEvidence, budget int) (*schema.Message, string) {
	user := schema.UserMessage("")
	parts := []schema.MessageInputPart{{Type: schema.ChatMessagePartTypeText}}
	var receipts []string
	used := 0
	seenPages := map[string]bool{}
	fullPages := len(candidates) > 1 || jointVisualQuestion.MatchString(request) || strings.Contains(request, "Table ") || strings.Contains(request, "表")
	for _, candidate := range candidates {
		h := candidate.hit
		if ctx.Err() != nil || len(parts) > maxReviewImages {
			break
		}
		label, _, _ := strings.Cut(candidate.label, "\nSource text:")
		text := []rune(candidate.label)
		if len(text) > 1000 {
			text = text[:1000]
		}
		count := max(1, h.lastPage-h.page+1)
		if count+len(parts)-1 > maxReviewImages {
			continue
		}
		usePage := count > 1 || (fullPages && candidate.hit.page > 0)
		if usePage {
			if count == 1 {
				h.lastPage = h.page
			}
			duplicate := true
			for p := h.page; p <= h.lastPage; p++ {
				if !seenPages[fmt.Sprintf("%s/%d", h.doc, p)] {
					duplicate = false
				}
			}
			if duplicate {
				continue
			}
		}
		desc := fmt.Sprintf("\nImage %d: %s\n", len(parts), string(text))
		if count > 1 {
			desc = fmt.Sprintf("\nImages %d to %d in ascending PDF page order: %s. Check panel boundaries and printed labels on each page.\n", len(parts), len(parts)+count-1, label)
		}
		cost := graph.NumTokensFromString(desc) + chartTokenReserve*count
		if cost > budget {
			continue
		}
		var images []string
		if usePage {
			images = reviewTablePages(ctx, h)
		}
		if count == 1 && len(images) == 0 {
			usePage = false
			if uri, _, _ := chartDataURI(ctx, h, readKBChart); uri != "" {
				images = []string{uri}
			}
		}
		if usePage && count == 1 {
			desc = fmt.Sprintf("\nImage %d: %s. This is the full original page. Read the caption, including sideways labels.\n", len(parts), label)
			cost = graph.NumTokensFromString(desc) + chartTokenReserve
			if cost > budget {
				continue
			}
		}
		if len(images) != count {
			continue
		}
		n := 0
		for _, uri := range images {
			n += len(uri)
		}
		if used+n > 12<<20 {
			continue
		}
		used += n
		budget -= cost
		request += desc
		for j, uri := range images {
			if usePage {
				seenPages[fmt.Sprintf("%s/%d", h.doc, h.page+j)] = true
			}
			parts = append(parts, schema.MessageInputPart{Type: schema.ChatMessagePartTypeImageURL, Image: &schema.MessageInputImage{MessagePartCommon: schema.MessagePartCommon{URL: new(uri)}}})
		}
		receipts = append(receipts, fmt.Sprintf("%s pdf_page=%s ref=%d full_page=%t", h.receiptIDs(), h.pageLabel(), h.ref, usePage))
	}
	if len(parts) == 1 {
		return nil, ""
	}
	parts[0].Text = request
	user.UserInputMultiContent = parts
	return user, fmt.Sprintf("Agentic chart review: %s images=%d encoded_bytes=%d", strings.Join(receipts, "; "), len(parts)-1, used)
}
