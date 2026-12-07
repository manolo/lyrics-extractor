// Lyrics Extractor for MuseScore
// Copyright (C) 2026 Manolo Carrasco (do2tis)
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Licensed under the GNU General Public License version 3 or later, with an
// additional attribution requirement under section 7(b): see LICENSE and ATTRIBUTION.md.

// Output formatting: renders chord+text lines
// Shared between MuseScore extension and Node.js CLI

// Invisible marker prefixed to chord lines so the PDF writer can identify them
// without heuristic detection. Use CHORD_LINE_MARKER to mark, stripChordMarker to remove.
var CHORD_LINE_MARKER = "\u200B"; // zero-width space

// Trailing chords found in the gap after a line that ends a section: this many or
// more count as a chords-only passage, which is left to the chord-only line printed
// under the section label of that gap instead of trailing the previous lyric line.
var TRAILING_CHORD_THRESHOLD = 4;

// Width the chord line has to fit for the PDF. A trailing run that would push it
// past this gets a line of its own instead of hanging after the lyric.
var MAX_CHORD_LINE_WIDTH = 70;

// --- Injected dependencies ---
// line-builder is injected via setLineBuilder() to avoid duplicating findPosForTick.
// QML caller passes LineBuilder; Node.js auto-wires via require().
var _lineBuilder = null;
function setLineBuilder(lb) { _lineBuilder = lb; }

// --- Internal helper (delegating to injected line-builder) ---
function findPosForTick(sylMap, tick) { return _lineBuilder.findPosForTick(sylMap, tick); }

// Expand text line by inserting spaces where chords need more room.
// placements: [{pos, chord}] sorted by pos (pos = position in original text)
// Returns { text, chordLine }
function expandTextForChords(text, placements) {
    if (placements.length === 0) return { text: text, chordLine: "" }; // no marker for empty chord lines

    // Single pass: compute actual chord positions (with min spacing) and text inserts together.
    // Trailing chords (pos >= text.length) get positioned but don't expand text.
    var cumShift = 0;
    var prevChordEnd = 0; // minimum start position for next chord
    var chordActualPos = [];
    var inserts = [];

    for (var j = 0; j < placements.length; j++) {
        var naturalPos = placements[j].pos;
        var isTrailing = naturalPos >= text.length;
        // Trailing chords: start after expanded text, not at inflated natural pos
        var shiftedPos = isTrailing ? Math.max(prevChordEnd, text.length + cumShift + 1) : naturalPos + cumShift;
        var actualPos = Math.max(shiftedPos, prevChordEnd);

        if (!isTrailing) {
            // In-text chord: expand text if needed
            var needed = actualPos - shiftedPos;
            if (needed > 0) {
                // Find word boundary: insert at nearest space.
                // Search forward to the next space after the chord position.
                // This ensures expansion goes between the current word and the next,
                // not before the current word (which would break alignment).
                var insertAt = naturalPos;
                // A chord pushed right by something standing in an earlier column takes its
                // word with it: the gap opens before the word, which cannot be done in the
                // middle of one, and the word lands under its chord again. Not so when this
                // placement shares the column with the one before it, which is the annotation
                // written beside a chord: there the word belongs to the chord and stays put,
                // and it is the annotation that moves on.
                var sharesColumn = j > 0 && placements[j - 1].pos === naturalPos;
                if (!sharesColumn && insertAt > 0 && insertAt < text.length &&
                        text.charAt(insertAt) !== ' ' && text.charAt(insertAt - 1) === ' ') {
                    // insertAt stays on the first letter of the word
                } else if (insertAt < text.length && text.charAt(insertAt) !== ' ') {
                    var fp = naturalPos + 1;
                    while (fp < text.length && text.charAt(fp) !== ' ') fp++;
                    if (fp < text.length) {
                        insertAt = fp;
                    } else {
                        // No space after: search backward
                        var bp = naturalPos;
                        while (bp > 0 && text.charAt(bp) !== ' ') bp--;
                        if (text.charAt(bp) === ' ') insertAt = bp;
                    }
                }
                inserts.push({ pos: insertAt, extra: needed });
                cumShift += needed;
            }
        }

        chordActualPos.push(actualPos);
        prevChordEnd = actualPos + placements[j].chord.length + 1;
    }

    // Build expanded text
    var expanded = text;
    if (inserts.length > 0) {
        expanded = "";
        var textIdx = 0;
        for (var k = 0; k < inserts.length; k++) {
            while (textIdx < inserts[k].pos && textIdx < text.length) {
                expanded += text[textIdx++];
            }
            for (var sp = 0; sp < inserts[k].extra; sp++) expanded += " ";
        }
        while (textIdx < text.length) expanded += text[textIdx++];
    }

    // Build chord line from computed actual positions
    var chordLine = "";
    for (var m = 0; m < placements.length; m++) {
        while (chordLine.length < chordActualPos[m]) chordLine += " ";
        chordLine += placements[m].chord;
    }

    return { text: expanded, chordLine: CHORD_LINE_MARKER + chordLine.replace(/\s+$/, "") };
}

// Render a system text label with numbering support.
// Supports two modes:
//   "Verse #"              -> auto-increment: VERSE 1, VERSE 2, ...
//   "Verse 1:2:1"          -> explicit sequence: VERSE 1, VERSE 2, VERSE 1, then VERSE
//   "Soloist ann:bob"        -> explicit sequence: SOLOIST ANN, SOLOIST BOB, then SOLOIST
//   "Verse 1-2-1"          -> explicit sequence with dash separator
// The sequence is the last space-separated token containing ":" or
// containing "-" with at least two separators (to avoid matching plain hyphens).
// labelCounters is an object tracking state per label base text.
function renderLabel(text, labelCounters) {
    var upper = text.toUpperCase();

    // Explicit sequence: last token has ":" or has 2+ dashes
    var lastSpace = upper.lastIndexOf(" ");
    if (lastSpace >= 0) {
        var base = upper.substring(0, lastSpace).trim();
        var tail = upper.substring(lastSpace + 1);
        var isColonSeq = tail.indexOf(":") >= 0;
        var dashParts = tail.split("-");
        var isDashSeq = dashParts.length >= 3;
        if (isColonSeq || isDashSeq) {
            var items = (isColonSeq ? tail.split(":") : dashParts).filter(function(v) { return v.trim() !== ""; });
            var seqKey = "_seq_" + base;
            if (!labelCounters[seqKey]) {
                labelCounters[seqKey] = { items: items, idx: 0 };
            }
            var seq = labelCounters[seqKey];
            if (seq.idx < seq.items.length) {
                upper = base + " " + seq.items[seq.idx].trim();
                seq.idx++;
            } else {
                // Sequence exhausted: return null to suppress label emission
                return null;
            }
            return upper;
        }
    }

    // Auto-increment: "Label #"
    if (upper.indexOf("#") >= 0) {
        var base2 = upper.replace(/#/g, "").trim();
        labelCounters[base2] = (labelCounters[base2] || 0) + 1;
        upper = upper.replace(/#/g, "" + labelCounters[base2]);
    }
    return upper;
}

// A section label written on a syllable of the word that opens a line belongs to the whole
// word: that word is the pickup into the section the label names, and heading the line after
// it leaves the section without its first words. This counts the leading sylMap entries the
// opening word covers, and answers 0 when the rule does not apply: a word of one syllable has
// nothing to straddle, and a word ending in . ! ? closes the phrase before it instead of
// opening the one after (specs/07-repeats.md 7.1.6).
function openingWordSyls(line) {
    if (!line || !line.text || !line.sylMap || line.sylMap.length < 2) return 0;
    var end = line.text.indexOf(" ");
    if (end < 0) end = line.text.length;
    var lastCh = line.text.charAt(end - 1);
    if (lastCh === "." || lastCh === "!" || lastCh === "?") return 0;
    var n = 0;
    while (n < line.sylMap.length && line.sylMap[n].pos < end) n++;
    return (n >= 2) ? n : 0;
}

// The tick a section label may still reach and head this line with: the last syllable of the
// opening word when that word is split, the start of the line otherwise.
function labelAnchorTick(line) {
    var n = openingWordSyls(line);
    return (n > 0) ? line.sylMap[n - 1].tick : line.startTick;
}

// Whether a label tick falls inside the word that opens the line. Not the same as comparing
// against the anchor: on a repeat pass the word is sung across the repeat barline, so the
// ticks within it run backwards and no inequality answers the question.
function labelInsideOpeningWord(line, tick) {
    var n = openingWordSyls(line);
    for (var i = 1; i < n; i++) {
        var from = line.sylMap[i - 1].tick;
        var to = line.sylMap[i].tick;
        if (to >= from) {
            if (tick > from && tick <= to) return true;
        } else if (tick <= to) {
            return true; // the word crosses a repeat jump and the label sits where it lands
        }
    }
    return false;
}

// Whether a label tick falls inside any word of the line, not just the one that opens it. A
// word cannot be broken in half by a heading, so the heading goes above the whole line
// (specs/07-repeats.md 7.1.6). A word that ends a sentence is left out, as it is there.
function labelInsideWord(line, tick) {
    if (!line || !line.text || !line.sylMap || line.sylMap.length < 2) return false;
    var text = line.text;
    for (var i = 1; i < line.sylMap.length; i++) {
        var prev = line.sylMap[i - 1];
        var cur = line.sylMap[i];
        // Two syllables of one word: no space between them in the printed line
        if (text.substring(prev.pos, cur.pos).indexOf(" ") >= 0) continue;
        var wordEnd = text.indexOf(" ", cur.pos);
        if (wordEnd < 0) wordEnd = text.length;
        var lastCh = text.charAt(wordEnd - 1);
        if (lastCh === "." || lastCh === "!" || lastCh === "?") continue;
        if (cur.tick >= prev.tick) {
            if (tick > prev.tick && tick <= cur.tick) return true;
        } else if (tick <= cur.tick) {
            return true;   // the word is sung across a repeat jump
        }
    }
    return false;
}

// The section a label names, without the number that tells one pass from another: a chorus
// headed "Estribillo 1" and "Estribillo 2:4" is the same section coming round, while
// "Capella" and "Estrofa 1" are two sections that may happen to sing the same words.
function labelBase(text) {
    var parts = String(text || "").trim().split(/\s+/);
    if (parts.length > 1) {
        var tail = parts[parts.length - 1];
        var isNumber = /^[0-9]+$/.test(tail);
        var isSequence = tail.indexOf(":") >= 0 || tail.indexOf("#") >= 0 ||
            tail.split("-").length >= 3;
        if (isNumber || isSequence) parts.pop();
    }
    return parts.join(" ").toLowerCase();
}

// Format a list of lines into chord+text output (simple verse mode)
// chordToTick limits which chords to include
// systemTexts: optional array of {tick, text} for section labels
function formatLines(lines, chords, lastOutputChord, chordToTick, systemTexts) {
    var output = "";
    var lastSysTextIdx = 0;
    var flLabelCounters = {};
    // Track the highest tick at which a chord was emitted (for coda dedup in the orchestrator)
    var lastEmittedChordTick = -1;

    for (var l = 0; l < lines.length; l++) {
        var line = lines[l];
        if (!line.text) continue;

        // Emit system texts that fall before this line, with interlude chords
        if (systemTexts) {
            var flAnchor = labelAnchorTick(line);
            while (lastSysTextIdx < systemTexts.length && systemTexts[lastSysTextIdx].tick <= flAnchor) {
                var flRendered = renderLabel(systemTexts[lastSysTextIdx].text, flLabelCounters);
                if (flRendered !== null) output += "\n- " + flRendered + " -\n";
                // Emit interlude chords between this label and the next label (or line start)
                var ilFrom = systemTexts[lastSysTextIdx].tick;
                var ilTo = (lastSysTextIdx + 1 < systemTexts.length && systemTexts[lastSysTextIdx + 1].tick <= line.startTick)
                    ? systemTexts[lastSysTextIdx + 1].tick : line.startTick;
                var ilChords = getInterludeChords(chords, ilFrom - 1, ilTo, lastOutputChord);
                if (ilChords.length > 0) {
                    output += wrapChordLine(ilChords.join("  "), 70) + "\n";
                    lastOutputChord = ilChords[ilChords.length - 1];
                    for (var ilt = chords.length - 1; ilt >= 0; ilt--) {
                        if (chords[ilt].tick > ilFrom && chords[ilt].tick < ilTo) {
                            if (chords[ilt].tick > lastEmittedChordTick) lastEmittedChordTick = chords[ilt].tick;
                            break;
                        }
                    }
                }
                lastSysTextIdx++;
            }
        }

        var chordFrom = line.startTick;
        var chordTo = (l + 1 < lines.length) ? lines[l + 1].startTick :
                      (chordToTick >= 0 ? chordToTick : -1);

        // Cap trailing chords at system text boundaries with instrumental sections
        if (systemTexts) {
            for (var stc = lastSysTextIdx; stc < systemTexts.length; stc++) {
                var stcTick = systemTexts[stc].tick;
                if (stcTick > line.endTick && (chordTo < 0 || stcTick < chordTo)) {
                    var chordsAfterLabel = 0;
                    for (var cal = 0; cal < chords.length; cal++) {
                        if (chords[cal].tick >= stcTick && (chordTo < 0 || chords[cal].tick < chordTo)) chordsAfterLabel++;
                    }
                    if (chordsAfterLabel >= 2) {
                        chordTo = stcTick;
                    }
                    break;
                }
            }
        }

        var placements = [];
        var trailingChords = [];
        var lastTrailingTick = -1;
        for (var ci = 0; ci < chords.length; ci++) {
            if (chords[ci].tick < chordFrom) continue;
            if (chordTo >= 0 && chords[ci].tick >= chordTo) break;
            if (chords[ci].chord === lastOutputChord) continue;

            if (chords[ci].tick <= line.endTick) {
                var posResult = findPosForTick(line.sylMap, chords[ci].tick);
                var targetPos = posResult.pos !== undefined ? posResult.pos : posResult;
                var snapped = posResult.snapped || false;
                // If chord snapped to the next syllable, position it so it ends before that word
                if (snapped && targetPos > 0 && line.text.charAt(targetPos) !== ' ' &&
                    line.text.charAt(targetPos - 1) === ' ') {
                    targetPos = Math.max(0, targetPos - chords[ci].chord.length);
                }
                placements.push({ pos: targetPos, chord: chords[ci].chord });
                if (chords[ci].tick > lastEmittedChordTick) lastEmittedChordTick = chords[ci].tick;
            } else {
                trailingChords.push(chords[ci].chord);
                if (chords[ci].tick > lastTrailingTick) lastTrailingTick = chords[ci].tick;
            }
            lastOutputChord = chords[ci].chord;
        }
        if (trailingChords.length > 0 && lastTrailingTick > lastEmittedChordTick) {
            lastEmittedChordTick = lastTrailingTick;
        }

        // Always append trailing chords to the chord line above the lyric.
        // Even if this overflows the 70-char budget, an inline trailing chord
        // is preferable to an orphan chord line between stanzas.
        if (trailingChords.length > 0) {
            var trailPos2 = line.text.length + 2;
            for (var tc = 0; tc < trailingChords.length; tc++) {
                placements.push({ pos: trailPos2, chord: trailingChords[tc] });
                trailPos2 += trailingChords[tc].length + 1;
            }
        }

        var result = expandTextForChords(line.text, placements);
        output += (result.chordLine || "") + "\n";
        output += result.text + "\n";
        // A stanza marker ends the stanza here, which the plain line layout has no other way to show
        if (line.stanzaBreak && l + 1 < lines.length) output += "\n";
    }

    output = output.replace(/\n{3,}/g, "\n\n");
    return { output: output, lastChord: lastOutputChord, lastChordTick: lastEmittedChordTick };
}

// Format lines using pre-assigned chord annotations from performance stream
// Renders chord line above each text line based on syllable positions
// chords: optional full chord array for interlude detection between stanzas
// introEntries: the intro in the order it is played, each chord with the tick it was written at.
// Optional: without it the intro is still printed whole, and only a split at a label falls back to
// the written order.
function formatPerfLines(lines, introChords, homeChord, title, chords, syllables, systemTexts, fullRepeat, repeatStartTick, repeats, introEntries) {
    // Abbreviate repeated stanzas (e.g. chorus appearing multiple times)
    // Skip abbreviation when fullRepeat is on (user wants everything written out)
    if (!fullRepeat) {
        lines = abbreviateRepeatedStanzas(lines, syllables, systemTexts);
    }

    // Track emitted system texts to avoid duplicates on repeat passes.
    // Store the highest tick reached before each backwards jump.
    // Only reset when high water advances significantly (new D.S. segment).
    var emittedSysTexts = {};
    // Labels emitted preemptively above an interlude chord block; the very
    // next line must skip them to avoid duplicating the label right after.
    var skipNextLineLabels = {};
    // Track whether a structural barline break occurred since the last label
    // was emitted. Used to decide whether to re-emit labels on repeat passes:
    // a section with internal barline breaks is a substantial block that
    // deserves its own label on each pass.
    var hadSectionBarSinceLabel = false;
    var inAbbreviatedSection = false;
    // An abbreviated stanza prints no chords, so the chord tracked as the last one is not
    // what was last heard. Only the line right after one may hide the home chord.
    var afterAbbreviation = false;
    var labelCounters = {}; // track emission count per label base for # replacement
    var lastRenderedLabel = {}; // raw text -> last rendered label (for re-emission without advancing sequence)
    // Track labeled chord sections already emitted (for abbreviation)
    var emittedLabeledChords = {};

    var output = "";
    var lastChord = null;
    var lastChordTick = -1;

    if (title) {
        output += "==== " + title.toUpperCase() + " ====\n\n"; // Mirror of orchestrator.formatTitle
    }

    // Split intro system texts: before intro chords vs after intro chords
    var introFirstChordTick = (introChords && introChords.length > 0 && chords && chords.length > 0) ? chords[0].tick : -1;
    var firstLineTick = (lines.length > 0) ? lines[0].startTick : 0;


    // System texts before the first intro chord (e.g. section label for the intro itself)
    var introLabel = "";
    if (systemTexts) {
        for (var sti = 0; sti < systemTexts.length; sti++) {
            if (systemTexts[sti].tick < firstLineTick && introFirstChordTick >= 0 && systemTexts[sti].tick <= introFirstChordTick) {
                introLabel = renderLabel(systemTexts[sti].text, labelCounters);
                if (introLabel !== null) output += "- " + introLabel + " -\n";
                // Don't track in emittedSysTexts: intro label is handled separately
            }
        }
    }

    // Collect system texts within the intro chord range (for splitting and repeat detection)
    var introSplitTicks = [];
    if (introChords && introChords.length > 0) {
        if (systemTexts && chords) {
            for (var sti2 = 0; sti2 < systemTexts.length; sti2++) {
                var st2Tick = systemTexts[sti2].tick;
                if (st2Tick > introFirstChordTick && st2Tick < firstLineTick) {
                    // Only split if there are at least 2 chords after this label
                    // (a real instrumental section, not just one chord before lyrics)
                    var chordsAfterSplit = 0;
                    for (var cac = 0; cac < chords.length; cac++) {
                        if (chords[cac].tick >= st2Tick && chords[cac].tick < firstLineTick) chordsAfterSplit++;
                    }
                    if (chordsAfterSplit >= 2) {
                        introSplitTicks.push({ tick: st2Tick, text: systemTexts[sti2].text });
                        emittedSysTexts[st2Tick + "_" + systemTexts[sti2].text] = true;
                    }
                }
            }
        }

        if (introSplitTicks.length === 0) {
            // No splits: emit all intro chords as one block
            output += wrapChordLine(introChords.join("  "), 70) + "\n\n";
        } else {
            // Split intro chords at each system text boundary.
            //
            // introEntries is the intro in the order it is played, each chord with the tick it was
            // written at, so a segment is the run of played chords whose written position falls
            // between two labels. Without it there is nothing to cut but the written order, and a
            // repeat printed that way says the impossible: after the last bar of the repeat comes
            // the bar after it, when what is played next is the first bar again.
            var haveEntries = introEntries && introEntries.length > 0;
            var splitFrom = introFirstChordTick;
            var splitLastChord = null;
            for (var sp = 0; sp <= introSplitTicks.length; sp++) {
                var splitTo = (sp < introSplitTicks.length) ? introSplitTicks[sp].tick : firstLineTick;
                var segChords = [];
                if (haveEntries) {
                    for (var se = 0; se < introEntries.length; se++) {
                        var entry = introEntries[se];
                        if (entry.tick < splitFrom || entry.tick >= splitTo) continue;
                        if (entry.chord !== splitLastChord) {
                            segChords.push(entry.chord);
                            splitLastChord = entry.chord;
                        }
                    }
                } else if (chords) {
                    for (var sc = 0; sc < chords.length; sc++) {
                        if (chords[sc].tick < splitFrom) continue;
                        if (chords[sc].tick >= splitTo) break;
                        if (chords[sc].chord !== splitLastChord) {
                            segChords.push(chords[sc].chord);
                            splitLastChord = chords[sc].chord;
                        }
                    }
                }
                if (segChords.length > 0) {
                    output += wrapChordLine(segChords.join("  "), 70) + "\n";
                }
                output += "\n";
                // The next segment starts where this one ended, otherwise every segment after
                // the first repeats the whole intro
                splitFrom = splitTo;
                // Emit the label for the next segment
                if (sp < introSplitTicks.length) {
                    var spLabel = renderLabel(introSplitTicks[sp].text, labelCounters);
                    if (spLabel !== null) output += "- " + spLabel + " -\n";
                }
            }
        }
        lastChord = introChords[introChords.length - 1];
        if (introLabel) {
            emittedLabeledChords[introLabel] = true;
        }
        // Emit pre-lyric labels that were NOT used as intro splits
        if (systemTexts) {
            for (var sti2c = 0; sti2c < systemTexts.length; sti2c++) {
                var st2cTick = systemTexts[sti2c].tick;
                if (st2cTick > introFirstChordTick && st2cTick < firstLineTick) {
                    var st2cKey = st2cTick + "_" + systemTexts[sti2c].text;
                    if (!emittedSysTexts[st2cKey]) {
                        var st2cLabel = renderLabel(systemTexts[sti2c].text, labelCounters);
                        if (st2cLabel !== null) {
                            output += "\n- " + st2cLabel + " -\n";
                        }
                        emittedSysTexts[st2cKey] = true;
                    }
                }
            }
        }
    } else {
        // No intro chords: still emit pre-lyric system texts
        if (systemTexts) {
            for (var sti2b = 0; sti2b < systemTexts.length; sti2b++) {
                if (systemTexts[sti2b].tick < firstLineTick && (introFirstChordTick < 0 || systemTexts[sti2b].tick > introFirstChordTick)) {
                    var sti2bLabel = renderLabel(systemTexts[sti2b].text, labelCounters);
                    if (sti2bLabel !== null) output += "\n- " + sti2bLabel + " -\n";
                    emittedSysTexts[systemTexts[sti2b].tick + "_" + systemTexts[sti2b].text] = true;
                }
            }
        }
    }

    // Where each line lets a label still reach it. Computed after abbreviateRepeatedStanzas
    // has had its say about which lines there are.
    var labelAnchors = [];
    for (var la = 0; la < lines.length; la++) labelAnchors.push(labelAnchorTick(lines[la]));

    for (var l = 0; l < lines.length; l++) {
        var line = lines[l];
        if (!line.text && !line.abbreviated) continue;

        // Insert system text labels before this line.
        // Match by: system text tick <= this line's anchor AND > the previous line's anchor.
        // On section boundaries (tick goes backwards due to repeat), reset prevStartTick.
        var hasLabelBefore = false;
        var lastLabelTick = -1;
        var labelInWord = false;
        if (systemTexts) {
            var prevStartTick = (l > 0) ? labelAnchors[l - 1] : -1;
            var isBackwards = labelAnchors[l] < prevStartTick;
            var repeatFloor = -1; // start of the repeat a regular backwards pass goes round
            if (isBackwards) {
                // Reset sectionBar tracking on backwards tick (new repeat pass)
                hadSectionBarSinceLabel = false;
                if (l > 0 && lines[l - 1].segmentBoundary) {
                    // D.S./D.C. jump: allow labels from the section the jump lands in, which
                    // is the last one at or before the target, and everything after it.
                    // Allowing them from the top of the score brought back the headings of
                    // every section before the segno, which this pass never plays; allowing
                    // them only from the target itself dropped the heading of the section it
                    // lands in, when its label sits a little earlier (a pickup measure).
                    prevStartTick = -1;
                    if (line.replayFromTick !== undefined && line.replayFromTick !== null) {
                        var landedLabelTick = -1;
                        for (var rft = 0; rft < systemTexts.length; rft++) {
                            if (systemTexts[rft].tick <= line.replayFromTick &&
                                systemTexts[rft].tick > landedLabelTick) {
                                landedLabelTick = systemTexts[rft].tick;
                            }
                        }
                        prevStartTick = (landedLabelTick >= 0) ? landedLabelTick - 1 : line.replayFromTick - 1;
                    }
                    emittedSysTexts = {};
                    lastRenderedLabel = {}; // new replay group: advance labels afresh
                } else {
                    // Regular repeat: emit labels from the repeat start tick
                    // (where |: is), not from tick 0. Find the repeat whose
                    // range contains the target tick to handle multiple repeats.
                    var localRepStart = repeatStartTick >= 0 ? repeatStartTick : 0;
                    if (repeats) {
                        for (var ri = 0; ri < repeats.length; ri++) {
                            if (labelAnchors[l] >= repeats[ri].startTick && labelAnchors[l] < repeats[ri].endTick) {
                                localRepStart = repeats[ri].startTick;
                                break;
                            }
                        }
                    }
                    prevStartTick = localRepStart - 1;
                    repeatFloor = localRepStart;
                }
            }

            for (var stj = 0; stj < systemTexts.length; stj++) {
                var stTick = systemTexts[stj].tick;
                // Skip intro label on forward pass (already emitted at the top).
                // On backwards tick, allow re-emission if there are multiple distinct labels,
                // UNLESS this is the introLabel (the header before intro chords, never re-emits).
                if (introFirstChordTick >= 0 && stTick <= introFirstChordTick) {
                    // Forward: always skip (emitted in intro section above)
                    if (!isBackwards) continue;
                    // Backwards: re-emit if multiple labels AND no labels between
                    // intro and first lyric (intro IS the repeat start, like HorasDeRonda).
                    // If there ARE labels within the intro CHORD range (not just before first lyric),
                    // the intro has sub-sections and is pre-repeat (should NOT re-emit).
                    // Labels after the last intro chord (e.g. Soloist) label the next section.
                    var lastIntroChordTick = introFirstChordTick;
                    if (chords) {
                        for (var lic = 0; lic < chords.length; lic++) {
                            if (chords[lic].tick < firstLineTick) lastIntroChordTick = chords[lic].tick;
                        }
                    }
                    var hasInternalSplit = false;
                    for (var isp = 0; isp < introSplitTicks.length; isp++) {
                        if (introSplitTicks[isp].tick <= lastIntroChordTick) { hasInternalSplit = true; break; }
                    }
                    if (hasInternalSplit) continue;
                    var distinctForIntro = Object.keys(emittedSysTexts).length;
                    if (distinctForIntro <= 1) continue;
                }
                if (!isBackwards && stTick < firstLineTick) continue;
                // On backwards tick, skip system texts already emitted in current repeat,
                // ONLY if this is the sole label emitted so far. If multiple different
                // labels were emitted (e.g. Verse + Chorus within same repeat),
                // re-emit on each pass. Also allow re-emission for abbreviated stanzas.
                var stKey = stTick + "_" + systemTexts[stj].text;
                // Only the labels of the repeat itself count (spec 1.4): an intro or a stanza
                // before the |: was emitted on the way in and is not part of what repeats.
                var distinctEmitted = Object.keys(emittedSysTexts).filter(function(k) {
                    return repeatFloor < 0 || parseInt(k, 10) >= repeatFloor;
                }).length;
                // On backwards pass with a single label: skip re-emission only
                // when the repeat is a simple verse alternation (no structural
                // barline breaks within the section). When there was a barline
                // break (e.g. end barline mid-section), each pass is a
                // substantial block that gets its own label.
                // Labels with # are numbered templates: always re-emit on each pass
                var isNumbered = systemTexts[stj].text.indexOf("#") >= 0;
                if (isBackwards && emittedSysTexts[stKey] && !line.abbreviated && !isNumbered && distinctEmitted <= 1 && !hadSectionBarSinceLabel) continue;
                // On backwards tick, skip system texts that are before the
                // first lyric when the backwards jump goes to or after the first
                // lyric. These are intro/pre-repeat labels already shown at the
                // top, not part of the repeated section.
                // Skip intro-region labels on repeat only if intro is outside the repeat range
                var _introInRep = fullRepeat && repeatStartTick >= 0 && introFirstChordTick >= 0 &&
                    introFirstChordTick >= repeatStartTick;
                if (isBackwards && !_introInRep && introFirstChordTick >= 0 && stTick <= introFirstChordTick && line.startTick >= firstLineTick) {
                    continue;
                }
                if (stTick > prevStartTick &&
                    (stTick <= labelAnchors[l] || labelInsideWord(line, stTick))) {
                    if (skipNextLineLabels[stKey]) continue;
                    var renderedLabel;
                    var rawText = systemTexts[stj].text;
                    // For sequence labels (e.g. "Verse 1::2::3::"), re-emitting within
                    // the same replay group should reuse the last rendered label without
                    // advancing the counter. This keeps both repeat passes of a D.S. replay
                    // under the same label (e.g. VERSE 2). For # labels, always advance.
                    var isSeqLabel = rawText.indexOf(":") >= 0;
                    var inJumpReplay = line._jumpReplay || false;
                    if (isBackwards && emittedSysTexts[stKey] && isSeqLabel) {
                        if (inJumpReplay && lastRenderedLabel[rawText]) {
                            // Within a D.S. replay: reuse last label (both repeat passes
                            // of the replay share the same label, e.g. VERSE 2).
                            var _upper2 = rawText.toUpperCase();
                            var _ls2 = _upper2.lastIndexOf(" ");
                            var _seqKey2 = (_ls2 >= 0) ? "_seq_" + _upper2.substring(0, _ls2).trim() : null;
                            var _seq2 = _seqKey2 ? labelCounters[_seqKey2] : null;
                            if (_seq2 && _seq2.idx >= _seq2.items.length) continue; // exhausted
                            renderedLabel = lastRenderedLabel[rawText];
                        } else if (!inJumpReplay) {
                            // Normal repeat: advance the sequence (each pass gets next label).
                            renderedLabel = renderLabel(rawText, labelCounters);
                            if (renderedLabel === null) continue;
                            lastRenderedLabel[rawText] = renderedLabel;
                        } else {
                            continue; // inJumpReplay but no lastRenderedLabel yet
                        }
                    } else {
                        renderedLabel = renderLabel(rawText, labelCounters);
                        if (renderedLabel === null) continue; // sequence exhausted, suppress
                        lastRenderedLabel[rawText] = renderedLabel;
                    }
                    output += "\n- " + renderedLabel + " -\n";
                    hasLabelBefore = true;
                    // A label this line took in because it fell inside one of its words sits
                    // past the line's own anchor. The next line reads that anchor to know what
                    // is left to emit, so it moves up to the label, which would otherwise be
                    // printed a second time above the line after this one.
                    if (stTick > labelAnchors[l]) labelAnchors[l] = stTick;
                    // A label written inside the opening word opens no gap before the line:
                    // the syllables it sits on are the ones being printed right under it, so
                    // there is no pickup zone and no instrumental section to draw.
                    var inWord = labelInsideOpeningWord(line, stTick);
                    if (inWord) labelInWord = true;
                    lastLabelTick = inWord ? -1 : stTick;
                    emittedSysTexts[stKey] = true;
                    hadSectionBarSinceLabel = false;
                    // Emit chord-only line for labeled instrumental sections
                    // (e.g. MUSIC with interlude chords between VERSE and CHORUS).
                    // Check chords in [stTick, nextLabelOrLineStart). Only emit when
                    // the gap is substantial (> 4 beats) and there are 2+ distinct chords.
                    // In compact mode (fullRepeat=false), deduplicate across repeat passes.
                    {
                        var _nlTick = line.startTick;
                        for (var _nlj = stj + 1; _nlj < systemTexts.length; _nlj++) {
                            if (systemTexts[_nlj].tick > stTick && systemTexts[_nlj].tick <= line.startTick) {
                                _nlTick = systemTexts[_nlj].tick;
                                break;
                            }
                        }
                        if (!inWord && _nlTick - stTick > 1920 && chords && stTick >= firstLineTick && (fullRepeat || !emittedLabeledChords[stKey])) {
                            var _ilChords = [];
                            var _ilLastChord = null;
                            for (var _ilc = 0; _ilc < chords.length; _ilc++) {
                                if (chords[_ilc].tick < stTick) continue;
                                if (chords[_ilc].tick >= _nlTick) break;
                                if (chords[_ilc].chord !== _ilLastChord) {
                                    _ilChords.push(chords[_ilc].chord);
                                    _ilLastChord = chords[_ilc].chord;
                                }
                            }
                            if (_ilChords.length >= 2) {
                                output += wrapChordLine(_ilChords.join("  "), 70) + "\n";
                                lastChord = _ilLastChord;
                                emittedLabeledChords[stKey] = true;
                            }
                        }
                    }
                }
            }
            // Reset: labels in skipNextLineLabels apply only to the immediately
            // next line after the interlude block that pre-emitted them.
            skipNextLineLabels = {};
        }

        // Abbreviated stanzas: if preceded by a system text label, show only the label.
        // If inside a labeled section where all stanzas are abbreviated, suppress them all.
        if (line.abbreviated) {
            afterAbbreviation = true;
            if (hasLabelBefore) {
                inAbbreviatedSection = true;
                // Reset to homeChord (not null) so the home chord suppression still
                // works at the start of the next non-abbreviated section.
                lastChord = homeChord || null;
                output += "\n";
                continue;
            }
            if (inAbbreviatedSection) {
                // Still in the same abbreviated section, suppress
                if (line.sectionEnd) output += "\n";
                continue;
            }
            output += "\n";
        } else {
            inAbbreviatedSection = false;
        }

        // Pickup zone: show chords that fall between the section label tick and the
        // first lyric syllable (anacrusis/pickup measure). These chords are placed at
        // position 0 of the chord line before the sylMap chords.
        var placements = [];
        if (hasLabelBefore && chords && lastLabelTick >= 0 && lastLabelTick < line.startTick) {
            var puLastChord = null;
            for (var pu = 0; pu < chords.length; pu++) {
                if (chords[pu].tick < lastLabelTick) continue;
                if (chords[pu].tick >= line.startTick) break;
                if (chords[pu].chord !== puLastChord) {
                    placements.push({ pos: 0, chord: chords[pu].chord });
                    puLastChord = chords[pu].chord;
                }
            }
            if (placements.length > 0) lastChord = puLastChord;
        }
        for (var si = 0; si < line.sylMap.length; si++) {
            var sm = line.sylMap[si];

            // A hole in the melody, where a syllable is held over several beats, is where a
            // score writes what the instruments do meanwhile. Such an annotation has no
            // syllable to sit on and the tail of the line starts later. It is hung on the
            // syllable that is being held, which is where it sounds, and the words after it
            // move right to make room, so the chord of the next word keeps its column.
            if (chords && si > 0) {
                var holeFrom = line.sylMap[si - 1].tick;
                // A pass that jumps over a skipped ending holds nothing across it
                var holeTo = line.sylMap[si - 1].skipFrom ? Math.min(sm.tick, line.sylMap[si - 1].skipFrom) : sm.tick;
                for (var hn = 0; hn < chords.length; hn++) {
                    if (chords[hn].tick >= holeTo) break;
                    if (chords[hn].tick <= holeFrom || !chords[hn].isText) continue;
                    if (chords[hn].chord === sm.chord) continue;
                    placements.push({ pos: line.sylMap[si - 1].pos, chord: chords[hn].chord });
                }
            }

            if (sm.chord && sm.chord !== lastChord) {
                // A chord change is always written. The one exception is the home chord at
                // the start of the line right after an abbreviated stanza: that stanza
                // printed no chords, so lastChord says nothing about what was last heard
                // and the home chord there is a return the reader already expects.
                // Never the very first chord of the song (lastChord !== null).
                // Exception: when a section label was just emitted and the home chord is a
                // dominant-seventh chord (ends with "7"), always show it. A dominant seventh
                // opening chord is musically significant (transient, resolves to another),
                // so suppressing it would hide information the player needs.
                var homeChordIsDomSeventh = hasLabelBefore && homeChord &&
                    homeChord.charAt(homeChord.length - 1) === '7';
                if (afterAbbreviation && !homeChordIsDomSeventh && placements.length === 0 && sm.pos <= 2 && homeChord && sm.chord === homeChord && lastChord !== null && lastChord !== homeChord) {
                    lastChord = sm.chord;
                    continue;
                }
                var chordPos = sm.pos;
                // If chord changed in a significant gap before this syllable (> 1 beat),
                // shift position to the space before the word to force text expansion.
                if (chords && si > 0) {
                    var prevSmTick = line.sylMap[si - 1].tick;
                    var sylGap = sm.tick - prevSmTick;
                    // Expand for gaps between syllables (> 1 beat)
                    if (sylGap > 480) for (var ci = 0; ci < chords.length; ci++) {
                        if (chords[ci].chord === sm.chord && chords[ci].tick > prevSmTick && chords[ci].tick < sm.tick) {
                            var gapPos = sm.pos - 1;
                            while (gapPos > 0 && line.text.charAt(gapPos) !== ' ') gapPos--;
                            if (gapPos > 0) chordPos = gapPos;
                            break;
                        }
                    }
                }
                placements.push({ pos: chordPos, chord: sm.chord });
                lastChord = sm.chord;
            }

            // A syllable carries one chord and findChordAtTick gives that slot to the harmony,
            // so an annotation sharing the tick would have nowhere to go. It is placed beside
            // the chord instead: the chord keeps the syllable, the words follow it, because
            // expandTextForChords pushes whatever comes second to the right.
            // Outside the block above on purpose, so the annotation survives on a syllable
            // whose chord was suppressed as a repeat or as a return to the home chord.
            if (chords) {
                for (var an = 0; an < chords.length; an++) {
                    if (chords[an].tick > sm.tick) break;
                    if (!chords[an].isText || chords[an].chord === sm.chord) continue;
                    // Not when the annotation is already the syllable's chord: with no harmony
                    // on that tick, findChordAtTick hands the slot to the annotation and it has
                    // been printed by the block above. Placing it again prints it twice.
                    if (chords[an].tick === sm.tick) {
                        placements.push({ pos: sm.pos, chord: chords[an].chord });
                    }
                }
            }
        }

        // Find trailing chords: between this line's endTick and next line's startTick.
        // Respect endChordTick: when a volta was skipped, cap the range to prevent
        // volta chords from leaking into a pass that doesn't play the volta.
        var trailingChords = [];
        if (chords) {
            var nextStartTick = (l + 1 < lines.length) ? lines[l + 1].startTick : -1;
            if (line.endChordTick && (nextStartTick < 0 || nextStartTick > line.endChordTick)) {
                nextStartTick = line.endChordTick;
            }
            var trailingRaw = getInterludeChords(chords, line.endTick, nextStartTick, lastChord);
            // The line can run past its last syllable, up to where the next line starts, and an
            // annotation in that stretch is seen by neither the syllables nor the tail. It is
            // printed at the end of the line, which is where it sounds.
            var lastSylTick = (line.sylMap.length > 0) ? line.sylMap[line.sylMap.length - 1].tick : -1;
            var heldAnnotations = [];
            if (lastSylTick >= 0) {
                for (var ha = 0; ha < chords.length; ha++) {
                    if (chords[ha].tick <= lastSylTick) continue;
                    if (chords[ha].tick >= line.endTick) break;
                    if (chords[ha].isText) heldAnnotations.push(chords[ha].chord);
                }
            }
            trailingChords = heldAnnotations.concat(trailingRaw);
        }
        // Append trailing chords to the chord line above the lyric (rule 3.5).
        // But when there are many trailing chords AND a section break follows,
        // leave them for the interlude handler (they belong between stanzas,
        // not crammed onto the current line).
        // When many trailing chords span a labeled instrumental section
        // (system text between this line and next), defer to interlude handler.
        var trailingHasLabel = false;
        var trailingLabelTick = -1;
        if (trailingChords.length >= TRAILING_CHORD_THRESHOLD && line.sectionEnd && systemTexts) {
            var trailNextStart = (l + 1 < lines.length) ? lines[l + 1].startTick : -1;
            for (var thl = 0; thl < systemTexts.length; thl++) {
                var thlTick = systemTexts[thl].tick;
                if (thlTick >= line.endTick && (trailNextStart < 0 || thlTick < trailNextStart)) {
                    trailingHasLabel = true; trailingLabelTick = thlTick; break;
                }
                // Backwards tick: label in replay range
                if (trailNextStart >= 0 && trailNextStart < line.endTick && thlTick <= line.endTick && thlTick >= trailNextStart) {
                    trailingHasLabel = true; break;
                }
            }
        }
        // With a label in the gap, the chord-only line printed under that label covers
        // the chords from the label onwards, but the ones before it belonged to nobody
        // and were dropped. Emit just that part here.
        var emitChords = trailingChords;
        if (trailingHasLabel) {
            emitChords = (trailingLabelTick > line.endTick)
                ? getInterludeChords(chords, line.endTick, trailingLabelTick, lastChord)
                : [];
        }
        // A run wide enough to push the chord line past the page width goes on a line
        // of its own between the stanzas; short tails stay after the lyric as before.
        var standaloneRun = "";
        if (emitChords.length > 0) {
            var trailingWidth = line.text.length + 2 + emitChords.join("  ").length;
            if (emitChords.length > 1 && trailingWidth > MAX_CHORD_LINE_WIDTH) {
                standaloneRun = wrapChordLine(emitChords.join("  "), MAX_CHORD_LINE_WIDTH);
            } else {
                var trailPos = line.text.length + 2;
                for (var tc = 0; tc < emitChords.length; tc++) {
                    placements.push({ pos: trailPos, chord: emitChords[tc] });
                    trailPos += emitChords[tc].length + 1;
                }
            }
            lastChord = emitChords[emitChords.length - 1];
            // Track last emitted chord tick to avoid coda duplication
            if (chords) {
                for (var lct = chords.length - 1; lct >= 0; lct--) {
                    if (chords[lct].chord === lastChord && chords[lct].tick > line.endTick) {
                        lastChordTick = chords[lct].tick; break;
                    }
                }
            }
        }

        var result = expandTextForChords(line.text, placements);
        if (!line.abbreviated) afterAbbreviation = false;
        // An empty chord line right under a heading that was written inside the opening word
        // shows as a blank between the heading and its first verse, and there are too few
        // newlines around it for the collapse at the end to swallow it.
        if (!line.abbreviated && (result.chordLine || !labelInWord)) {
            output += (result.chordLine || "") + "\n";
        }
        output += result.text + "\n";
        if (standaloneRun) output += standaloneRun + "\n";

        // Track structural barline breaks for label re-emission logic
        if (line.sectionBar) hadSectionBarSinceLabel = true;

        // Stanza break after section boundaries
        if (line.sectionEnd) {
            output += "\n";

            // Interlude chords between stanzas (only if not already handled as trailing).
            // A labeled gap is intentionally excluded: the chord-only line under the
            // section label already printed those chords, and routing them through the
            // interlude handler here would emit the next label before them.
            if (chords && l + 1 < lines.length && trailingChords.length === 0) {
                var nextLine = lines[l + 1];
                var interlude;
                if (nextLine.startTick < line.endTick) {
                    // Backwards tick (repeat pass or D.S. replay).
                    // Include intro chords only if the repeat goes back before first lyric
                    // AND this is NOT a D.S./D.C. segment boundary (D.S. jumps to segno, not intro).
                    var nextIsBackwards = nextLine.startTick < line.endTick;
                    var goesBeforeFirstLyric = !line.segmentBoundary &&
                        (nextLine.startTick < firstLineTick ||
                        (nextIsBackwards && introChords && introChords.length > 0 && nextLine.startTick <= firstLineTick));
                    var interludeFrom = goesBeforeFirstLyric ? -1 : nextLine.startTick;
                    interlude = getInterludeChords(chords, interludeFrom, nextLine.startTick, null);
                } else {
                    interlude = getInterludeChords(chords, line.endTick, nextLine.startTick, lastChord);
                }
                if (interlude.length > 0) {
                    // Check if these interlude chords are the same as the intro.
                    // Skip them only if the intro is OUTSIDE the repeat range.
                    // When the intro is inside the repeat (introFirstChordTick >= repeatStartTick),
                    // the chords should replay on each pass.
                    var isRepeatPass = nextLine.startTick < line.endTick;
                    // Check if intro is inside the repeat that contains the lyrics
                    // (not any repeat). Find the repeat that contains firstLineTick.
                    var lyricRepeatStart = -1;
                    if (repeats) {
                        for (var lri = 0; lri < repeats.length; lri++) {
                            if (firstLineTick >= repeats[lri].startTick && firstLineTick < repeats[lri].endTick) {
                                lyricRepeatStart = repeats[lri].startTick;
                                break;
                            }
                        }
                    }
                    if (lyricRepeatStart < 0 && repeatStartTick >= 0) lyricRepeatStart = repeatStartTick;
                    var introInsideRepeat = lyricRepeatStart >= 0 && introFirstChordTick >= 0 &&
                        introFirstChordTick >= lyricRepeatStart;
                    // With --full, repeat the intro chords when inside the repeat range.
                    // Without --full, skip them (already shown at the top).
                    var showIntroOnRepeat = introInsideRepeat && fullRepeat;
                    // Suppress when interlude chords are a subset of the intro
                    // (already shown at top) and intro is not inside the lyrics repeat.
                    var isIntroSubset = false;
                    if (goesBeforeFirstLyric && !showIntroOnRepeat && introChords && introChords.length > 0) {
                        var introSet = {};
                        for (var ics = 0; ics < introChords.length; ics++) introSet[introChords[ics]] = true;
                        isIntroSubset = true;
                        for (var icl = 0; icl < interlude.length; icl++) {
                            if (!introSet[interlude[icl]]) { isIntroSubset = false; break; }
                        }
                    }
                    var isIntroRepeat = isIntroSubset ||
                        (!showIntroOnRepeat && introChords && introChords.length > 0 &&
                        interlude.length === introChords.length &&
                        interlude.join(",") === introChords.join(","));
                    var introIncludedInRepeat = isRepeatPass && showIntroOnRepeat;
                    if (isIntroRepeat) {
                        // Intro chords already shown at the top, skip chords.
                        // But when the intro is inside the repeat, emit the label
                        if (introInsideRepeat && isRepeatPass && systemTexts) {
                            for (var iil = 0; iil < systemTexts.length; iil++) {
                                if (systemTexts[iil].tick <= introFirstChordTick) {
                                    var iilLabel = renderLabel(systemTexts[iil].text, labelCounters);
                                    if (iilLabel !== null) output += "\n- " + iilLabel + " -\n";
                                    var iilKey = systemTexts[iil].tick + "_" + systemTexts[iil].text;
                                    emittedSysTexts[iilKey] = true;
                                }
                            }
                        }
                        output += "\n";
                    } else {
                        // If a system text label belongs above the interlude (e.g.
                        // "Music" on the second pass of a repeat), emit it first
                        // so the chords sit under their label. Mark the labels in
                        // skipNextLineLabels so the next-line loop does not emit
                        // the same label again right after.
                        // Only pre-emit labels strictly before nextLine.startTick:
                        // a label AT nextLine.startTick belongs to that line, not
                        // to the interlude.
                        if (systemTexts) {
                            for (var ilst = 0; ilst < systemTexts.length; ilst++) {
                                var ilstTick = systemTexts[ilst].tick;
                                if (ilstTick >= nextLine.startTick) continue;
                                // On repeat passes with intro in repeat, only emit labels
                                // that are within the intro chord range (not post-intro labels).
                                if (introIncludedInRepeat) {
                                    var lastIntroCTick = introChords.length > 0 && chords ? chords[0].tick : 0;
                                    for (var licc = 0; licc < chords.length; licc++) {
                                        if (chords[licc].tick < firstLineTick) lastIntroCTick = chords[licc].tick;
                                    }
                                    if (ilstTick > lastIntroCTick) continue;
                                }
                                // Skip intro-region labels when intro is NOT part of the repeat.
                                if (!introIncludedInRepeat && ilstTick < firstLineTick &&
                                    nextLine.startTick >= firstLineTick) continue;
                                if (introFirstChordTick >= 0 && ilstTick <= introFirstChordTick &&
                                    Object.keys(emittedSysTexts).length <= 1) continue;
                                var ilstKey = ilstTick + "_" + systemTexts[ilst].text;
                                if (skipNextLineLabels[ilstKey]) continue;
                                var ilstLabel = renderLabel(systemTexts[ilst].text, labelCounters);
                                if (ilstLabel === null) continue;
                                output += "- " + ilstLabel + " -\n";
                                emittedSysTexts[ilstKey] = true;
                                skipNextLineLabels[ilstKey] = true;
                            }
                        }
                        output += wrapChordLine(interlude.join("  "), 70) + "\n\n";
                        lastChord = interlude[interlude.length - 1];
                    }
                }
            }
        }
    }

    // Coda instrumental: chords after the last line with no lyrics.
    // Skip if the last line is abbreviated or already has trailing chords.
    // Use lastChordTick if trailing chords were emitted, else lastLine.endTick.
    // Skip when endTick < startTick (DC/DS lead-in remapped backwards):
    // codaFromTick would be 0, dumping all chords. The orchestrator handles these.
    if (chords && lines.length > 0) {
        var lastLine = lines[lines.length - 1];
        if (!lastLine.abbreviated && lastLine.endTick >= lastLine.startTick) {
            var codaFromTick = Math.max(lastLine.endTick, lastChordTick);
            var codaToTick = lastLine.endChordTick || -1;
            var codaChords = getInterludeChords(chords, codaFromTick, codaToTick, lastChord);
            if (codaChords.length > 0) {
                output += "\n" + wrapChordLine(codaChords.join("  "), 70) + "\n";
            }
        }
    }

    // Collapse 3+ consecutive newlines to 2 (single blank line)
    output = output.replace(/\n{3,}/g, "\n\n");
    // Remove consecutive duplicate labels with no content between them
    // (e.g. "- VERSE -\n\n- VERSE -" from D.S. repeat passes)
    output = output.replace(/(- .+ -)\n\n\1/g, "$1");
    return { text: output };
}

// Detect repeated stanzas (e.g. chorus) and abbreviate subsequent occurrences.
// Groups lines into stanzas by sectionEnd, compares text fingerprints,
// and replaces duplicates with an incipit + "..."
// Only abbreviates stanzas from single-verse sections (not multi-verse like verses).
// syllables: optional raw syllable array to check verse count at source ticks.
// An abbreviated stanza replaces the lines it stands for, so it has to carry the flags
// the caller reads from a line: whether a replay group ends there, and whether it belongs
// to a replay. Losing them left a numbered label reusing its previous value instead of
// advancing on the next pass.
function _groupFlags(lines, idxs) {
    var flags = { segmentBoundary: false, _jumpReplay: false };
    for (var i = 0; i < idxs.length; i++) {
        if (lines[idxs[i]].segmentBoundary) flags.segmentBoundary = true;
        if (lines[idxs[i]]._jumpReplay) flags._jumpReplay = true;
    }
    return flags;
}

function abbreviateRepeatedStanzas(lines, syllables, systemTexts) {
    if (lines.length === 0) return lines;

    // Group line indices into stanzas
    var stanzas = [];
    var current = [];
    for (var i = 0; i < lines.length; i++) {
        current.push(i);
        if (lines[i].sectionEnd || i === lines.length - 1) {
            stanzas.push(current);
            current = [];
        }
    }

    if (stanzas.length < 2) return lines;

    // Check which stanzas come from multi-verse source sections.
    // A stanza is multi-verse if ANY tick in its range has syllables in multiple verses.
    var isMultiVerse = {};
    if (syllables && syllables.length > 0) {
        for (var sv = 0; sv < stanzas.length; sv++) {
            var firstTick = lines[stanzas[sv][0]].startTick;
            var lastTick = lines[stanzas[sv][stanzas[sv].length - 1]].endTick;
            var versesInRange = {};
            for (var si = 0; si < syllables.length; si++) {
                if (syllables[si].tick >= firstTick && syllables[si].tick <= lastTick) {
                    versesInRange[syllables[si].verse] = true;
                }
            }
            if (Object.keys(versesInRange).length > 1) {
                isMultiVerse[sv] = true;
            }
        }
    }

    // Compute text fingerprint per stanza (lowercase, trimmed)
    var fingerprints = [];
    for (var s = 0; s < stanzas.length; s++) {
        var text = "";
        for (var j = 0; j < stanzas[s].length; j++) {
            if (text) text += " ";
            text += lines[stanzas[s][j]].text || "";
        }
        fingerprints.push(text.trim().toLowerCase().replace(/[.,!?;:]+/g, ""));
    }

    // Find duplicates: map fingerprint to first occurrence index.
    // Only abbreviate a duplicate if a system text label falls at or before
    // the stanza's start tick. This ensures structural repeats within the
    // same section (e.g. the closing line of a verse) are NOT abbreviated,
    // while repeated sections with their own label (e.g. a second chorus) ARE.
    // Also detect prefix matches: when a stanza starts with the same lines as
    // an earlier one but has extra lines (e.g. volta 2 adds a phrase), abbreviate
    // the common prefix and keep only the extra lines.
    // What has been sung, per section: a stanza repeats when its own section comes round
    // again, so each section keeps its own record of what it has already sung
    var seen = {};
    var toAbbreviate = {};
    var prefixMatch = {}; // s2 -> { sourceStanza, commonLines }
    var sectionAbbreviated = false;   // a stanza of the section we are in has been abbreviated

    // Build per-line fingerprints for prefix comparison
    var lineFingerprints = [];
    for (var lf = 0; lf < lines.length; lf++) {
        lineFingerprints.push((lines[lf].text || "").trim().toLowerCase().replace(/[.,!?;:]+/g, ""));
    }

    for (var s2 = 0; s2 < stanzas.length; s2++) {
        var fp = fingerprints[s2];
        if (!fp) continue;

        // Check if a label precedes this stanza
        var stanzaStart = lines[stanzas[s2][0]].startTick;
        var prevStanzaEnd = (s2 > 0) ? lines[stanzas[s2 - 1][stanzas[s2 - 1].length - 1]].endTick : -1;
        var isBackwardsTick = stanzaStart < prevStanzaEnd;
        var hasLabelBefore = false;
        if (systemTexts) {
            for (var stl = 0; stl < systemTexts.length; stl++) {
                if (isBackwardsTick) {
                    if (systemTexts[stl].tick <= stanzaStart) { hasLabelBefore = true; break; }
                } else {
                    if (systemTexts[stl].tick > prevStanzaEnd && systemTexts[stl].tick <= stanzaStart) {
                        hasLabelBefore = true; break;
                    }
                }
            }
        }
        var isReplay = false;
        for (var sr = 0; sr < stanzas[s2].length; sr++) {
            if (lines[stanzas[s2][sr]]._jumpReplay) { isReplay = true; break; }
        }
        // A section of more than one stanza carries its label on the first of them, so only that
        // first stanza has a label before it. Once it has been abbreviated, the stanzas that
        // follow it belong to the same abbreviated section and go the same way: a chorus of two
        // stanzas used to lose the first and print the second. A stanza that is not a repeat ends
        // the run, so a section that carries on with something new keeps the protection this rule
        // exists for.
        var canAbbreviate = !systemTexts || !systemTexts.length || hasLabelBefore || isReplay ||
            sectionAbbreviated;

        // Which section is singing this stanza: the last label written at or before it. A
        // stanza is a repeat when its own section comes round again, not when another section
        // happens to open with the same words, which is what a song that sings its title a
        // capella and again at the top of the verse does.
        var stanzaSection = "";
        if (systemTexts) {
            var sectionTick = -1;
            for (var ssl = 0; ssl < systemTexts.length; ssl++) {
                if (systemTexts[ssl].tick <= stanzaStart && systemTexts[ssl].tick > sectionTick) {
                    sectionTick = systemTexts[ssl].tick;
                    stanzaSection = labelBase(systemTexts[ssl].text);
                }
            }
        }

        var fpKey = stanzaSection + "\u0000" + fp;
        if (seen[fpKey] !== undefined) {
            if (canAbbreviate) {
                toAbbreviate[s2] = true;
                sectionAbbreviated = true;
            }
        } else {
            sectionAbbreviated = false;
            // Check for prefix match: does this stanza start with lines
            // identical to a previously seen shorter stanza?
            var foundPrefix = false;
            for (var seenFp in seen) {
                // A prefix match says a stanza grows on an earlier one, which happens across
                // sections too: a second ending that adds a phrase to what the first sang
                var seenIdx = seen[seenFp];
                var seenLines = stanzas[seenIdx];
                var curLines = stanzas[s2];
                if (curLines.length > seenLines.length) {
                    // Compare line-by-line
                    var allMatch = true;
                    for (var pl = 0; pl < seenLines.length; pl++) {
                        if (lineFingerprints[curLines[pl]] !== lineFingerprints[seenLines[pl]]) {
                            allMatch = false; break;
                        }
                    }
                    if (allMatch && canAbbreviate) {
                        prefixMatch[s2] = { sourceStanza: seenIdx, commonLines: seenLines.length };
                        foundPrefix = true;
                        break;
                    }
                }
            }
            if (!foundPrefix) {
                seen[fpKey] = s2;
            }
        }
    }

    if (Object.keys(toAbbreviate).length === 0 && Object.keys(prefixMatch).length === 0) return lines;

    // Build new lines array, replacing duplicate stanzas with incipit
    var result = [];
    for (var s3 = 0; s3 < stanzas.length; s3++) {
        if (prefixMatch[s3]) {
            // Prefix match: abbreviate the common lines, keep the extra ones.
            // Emit an abbreviated marker for the common prefix, then the extra lines.
            var pm = prefixMatch[s3];
            var pmFirstIdx = stanzas[s3][0];
            var pmFlags = _groupFlags(lines, stanzas[s3].slice(0, pm.commonLines));
            result.push({
                text: "",
                sylMap: [],
                startTick: lines[pmFirstIdx].startTick,
                endTick: lines[stanzas[s3][pm.commonLines - 1]].endTick,
                sectionEnd: false,
                abbreviated: true,
                segmentBoundary: pmFlags.segmentBoundary,
                _jumpReplay: pmFlags._jumpReplay
            });
            // Emit extra lines (the non-common tail)
            for (var px = pm.commonLines; px < stanzas[s3].length; px++) {
                result.push(lines[stanzas[s3][px]]);
            }
        } else if (toAbbreviate[s3]) {
            // Build abbreviated text: first line or first 30+ chars
            var firstIdx = stanzas[s3][0];
            var abbrevText = lines[firstIdx].text || "";
            // If first line is long enough, use it; otherwise concatenate more
            if (abbrevText.length < 30 && stanzas[s3].length > 1) {
                for (var a = 1; a < stanzas[s3].length && abbrevText.length < 30; a++) {
                    abbrevText += " " + (lines[stanzas[s3][a]].text || "");
                }
                // Trim to a word boundary near 30+ chars
                if (abbrevText.length > 35) {
                    var cutoff = abbrevText.indexOf(" ", 25);
                    if (cutoff > 0 && cutoff < 45) {
                        abbrevText = abbrevText.substring(0, cutoff);
                    }
                }
            }
            // Remove trailing punctuation before adding ...
            abbrevText = abbrevText.replace(/[,.\s]+$/, "");
            abbrevText += "...";

            var lastIdx = stanzas[s3][stanzas[s3].length - 1];
            var abFlags = _groupFlags(lines, stanzas[s3]);
            result.push({
                text: abbrevText,
                sylMap: [],
                startTick: lines[firstIdx].startTick,
                endTick: lines[lastIdx].endTick,
                sectionEnd: true,
                abbreviated: true,
                segmentBoundary: abFlags.segmentBoundary,
                _jumpReplay: abFlags._jumpReplay
            });
        } else {
            for (var b = 0; b < stanzas[s3].length; b++) {
                result.push(lines[stanzas[s3][b]]);
            }
        }
    }

    return result;
}

// Wrap a chord line to max width, splitting at chord boundaries
function wrapChordLine(chordsStr, maxWidth) {
    if (chordsStr.length <= maxWidth) return CHORD_LINE_MARKER + chordsStr;
    var lines = [];
    while (chordsStr.length > maxWidth) {
        var cut = chordsStr.lastIndexOf("  ", maxWidth);
        if (cut <= 0) cut = chordsStr.indexOf("  ", maxWidth);
        if (cut <= 0) break;
        lines.push(CHORD_LINE_MARKER + chordsStr.substring(0, cut));
        chordsStr = chordsStr.substring(cut).replace(/^\s+/, "");
    }
    if (chordsStr) lines.push(CHORD_LINE_MARKER + chordsStr);
    return lines.join("\n");
}

// Get unique chord names in a tick range, skipping the lastChord
function getInterludeChords(chords, fromTick, toTick, lastChord) {
    var result = [];
    for (var i = 0; i < chords.length; i++) {
        if (chords[i].tick <= fromTick) continue;
        if (toTick >= 0 && chords[i].tick >= toTick) break;
        if (chords[i].chord !== lastChord) {
            result.push(chords[i].chord);
            lastChord = chords[i].chord;
        }
    }
    return result;
}

// Strip chord line markers from output text (for display/copy)
function stripChordMarkers(text) {
    return text.replace(/\u200B/g, "");
}

// The text as a person reads it: no markers, and an annotation in round brackets.
//
// Braces are the form the pipeline carries, because they cannot be confused with anything a
// chord says and so tell the PDF what to colour and ChordPro what to write as [*text]. That
// argument is about programs reading the line. On a page a reader is not going to mistake
// "(muy suave)" for a chord, and brackets are what a musician writes by hand, so this is the
// last step before the words reach somebody: after the PDF and the .cho have been made from
// the braced form, never before.
function forReading(text) {
    return stripChordMarkers(text).replace(/\{([^}\n]*)\}/g, "($1)");
}

// Remove entire chord lines from output (lyrics only mode)
// Also collapses extra alignment spaces in lyric lines
function stripChordLines(text) {
    return text.split("\n").filter(function(line) {
        return line.length === 0 || line.charAt(0) !== CHORD_LINE_MARKER;
    }).map(function(line) {
        return line.replace(/ {2,}/g, " ");
    }).join("\n").replace(/\n{3,}/g, "\n\n");
}

if (typeof exports !== "undefined") {
    // Auto-wire line-builder in Node.js context
    _lineBuilder = require("./line-builder");

    exports.CHORD_LINE_MARKER = CHORD_LINE_MARKER;
    exports.stripChordMarkers = stripChordMarkers;
    exports.forReading = forReading;
    exports.stripChordLines = stripChordLines;
    exports.formatLines = formatLines;
    exports.formatPerfLines = formatPerfLines;
    exports.findPosForTick = findPosForTick;
    exports.expandTextForChords = expandTextForChords;
    exports.getInterludeChords = getInterludeChords;
    exports.abbreviateRepeatedStanzas = abbreviateRepeatedStanzas;
    exports.wrapChordLine = wrapChordLine;
    exports.renderLabel = renderLabel;
    exports.labelAnchorTick = labelAnchorTick;
    exports.setLineBuilder = setLineBuilder;
}
