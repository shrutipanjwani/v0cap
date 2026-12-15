// Command checkstream independently checks a single Terminal v1 SSE feed.
// It has no access to strategy definitions, accounts or execution.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math"
	"os"
	"strings"
)

type frame struct {
	Protocol, Stream, Market, Kind string
	Sequence, At                   int64
	Packet                         *int64
	Quote                          struct {
		At, Slot   int64
		SlotIndex  *int64
		Bids, Asks [][2]float64
		Bid, Ask   float64
		Transport  string
	}
	Signal struct {
		Values map[string]any
	}
}

func depth(side [][2]float64, bid bool) (float64, error) {
	if len(side) == 0 || len(side) > 8 {
		return 0, fmt.Errorf("invalid depth")
	}
	var total float64
	for i, level := range side {
		if level[0] <= 0 || level[1] <= 0 {
			return 0, fmt.Errorf("non-positive level")
		}
		if i > 0 && ((bid && level[0] >= side[i-1][0]) || (!bid && level[0] <= side[i-1][0])) {
			return 0, fmt.Errorf("unordered depth")
		}
		if i < 5 {
			total += level[1]
		}
	}
	return total, nil
}

func verify(f frame, prev *frame) error {
	q := f.Quote
	if q.Slot <= 0 || q.At != f.At || q.Bid >= q.Ask {
		return fmt.Errorf("invalid book header")
	}
	if (q.Transport != "http" && q.Transport != "ws") || (q.Transport == "http") != (q.SlotIndex == nil) {
		return fmt.Errorf("transport mismatch")
	}
	if prev != nil {
		p := prev.Quote
		if q.At < p.At || q.At-p.At > 5000 || q.Slot < p.Slot || (q.Slot == p.Slot && (q.SlotIndex == nil || p.SlotIndex == nil || *q.SlotIndex <= *p.SlotIndex)) {
			return fmt.Errorf("unexpected book cursor")
		}
		if (prev.Packet == nil) != (f.Packet == nil) || (f.Packet != nil && *prev.Packet >= *f.Packet) {
			return fmt.Errorf("unexpected paper cursor")
		}
	}
	bid, err := depth(q.Bids, true)
	if err != nil {
		return err
	}
	ask, err := depth(q.Asks, false)
	if err != nil {
		return err
	}
	if q.Bids[0][0] != q.Bid || q.Asks[0][0] != q.Ask {
		return fmt.Errorf("top-of-book mismatch")
	}
	for id, want := range map[string]float64{"bid-depth-5-levels": 100 * bid / (bid + ask), "spread-from-bid": 10000 * (q.Ask - q.Bid) / q.Bid} {
		got, ok := f.Signal.Values[id].(float64)
		if !ok || math.Abs(got-want) > 1e-9 {
			return fmt.Errorf("%s mismatch: observed %v, expected %g", id, f.Signal.Values[id], want)
		}
	}
	return nil
}

func main() {
	limit := flag.Int("books", 0, "stop after this many verified books (zero reads until EOF)")
	flag.Parse()
	scanner := bufio.NewScanner(os.Stdin)
	var last, book *frame
	var books, gaps int
	var market, id string
	reset := false
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case line == "event: reset":
			last = nil
			book = nil
			reset = true
		case strings.HasPrefix(line, "id: "):
			id = strings.TrimPrefix(line, "id: ")
		case strings.HasPrefix(line, "data: "):
			if reset {
				reset = false
				continue
			}
			var f frame
			if err := json.Unmarshal([]byte(line[6:]), &f); err != nil {
				log.Fatal(err)
			}
			if market == "" {
				market = f.Market
			}
			if f.Protocol != "v0cap.terminal.v1" || f.Stream == "" || market == "" || f.Market != market || f.Sequence < 1 || id != fmt.Sprintf("%s:%d", f.Stream, f.Sequence) {
				log.Fatal("invalid event envelope")
			}
			if last != nil && (last.Stream != f.Stream || last.Sequence+1 != f.Sequence) {
				log.Fatal("non-contiguous stream without reset")
			}
			last = &f
			switch f.Kind {
			case "gap":
				gaps++
				book = nil
			case "book":
				if err := verify(f, book); err != nil {
					log.Fatalf("%s: %v", id, err)
				}
				books++
				book = &f
			default:
				log.Fatal("unknown frame kind")
			}
		}
		if *limit > 0 && books >= *limit {
			break
		}
	}
	if err := scanner.Err(); err != nil {
		log.Fatal(err)
	}
	if books == 0 || books < *limit {
		log.Fatalf("incomplete input: %d books", books)
	}
	fmt.Printf("%s verified %d books, %d gaps\n", market, books, gaps)
}
