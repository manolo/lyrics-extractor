// Lyrics Extractor for MuseScore
// Copyright (C) 2026 Manolo Carrasco (do2tis)
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Licensed under the GNU General Public License version 3 or later, with an
// additional attribution requirement under section 7(b): see LICENSE and ATTRIBUTION.md.

// Line building from words
// Shared between MuseScore extension and Node.js CLI

// --- Injected dependencies ---
// text-utils is injected via setTextUtils() to avoid duplicating code.
// QML caller passes TextUtils; Node.js auto-wires via require().
var _textUtils = null;
function setTextUtils(tu) { _textUtils = tu; }

// --- Internal helpers (delegating to injected text-utils) ---
function isLetter(ch) { return _textUtils.isLetter(ch); }
function isSynalephaMarker(ch) { return _textUtils.isSynalephaMarker(ch); }
function cleanWordText(text) { return _textUtils.cleanWordText(text); }

// Find text position for a chord tick using syllable map.
// When the chord falls in the second half of a gap between syllables,
// snap to the next syllable position (the chord sounds closer to the next word).
function findPosForTick(sylMap, tick) {
    var bestPos = 0;
    var bestIdx = -1;
    for (var i = 0; i < sylMap.length; i++) {
        if (sylMap[i].tick <= tick) {
            bestPos = sylMap[i].pos;
            bestIdx = i;
        } else {
            break;
        }
    }
    // Snap to next syllable if chord is in the second half of the gap.
    // Position at the space before the next word so the chord doesn't sit on the syllable.
    if (bestIdx >= 0 && bestIdx + 1 < sylMap.length) {
        var prevTick = sylMap[bestIdx].tick;
        var nextTick = sylMap[bestIdx + 1].tick;
        var midpoint = prevTick + (nextTick - prevTick) / 2;
        if (tick > midpoint) {
            return { pos: sylMap[bestIdx + 1].pos, snapped: true };
        }
    }
    return { pos: bestPos, snapped: false };
}

// Build lines from words: text with syllable-level tick->position mapping
function buildLinesFromWords(words, chords) {
    var lines = [];
    var currentLineText = "";
    var currentSylMap = [];
    var currentLineStartTick = -1;

    for (var w = 0; w < words.length; w++) {
        var word = words[w];
        var wordText = cleanWordText(word.text);

        if (currentLineStartTick < 0) currentLineStartTick = word.tick;

        var wordStartPos = currentLineText.length > 0 ? currentLineText.length + 1 : 0;

        if (word.sylTicks) {
            for (var st = 0; st < word.sylTicks.length; st++) {
                var smEntry = {
                    tick: word.sylTicks[st].tick,
                    pos: wordStartPos + word.sylTicks[st].offset,
                    chord: word.sylTicks[st].chord || null
                };
                if (word.sylTicks[st].skipFrom) smEntry.skipFrom = word.sylTicks[st].skipFrom;
                currentSylMap.push(smEntry);
            }
        } else {
            currentSylMap.push({ tick: word.tick, pos: wordStartPos, chord: null });
        }

        // Don't insert a space when the next word starts with punctuation:
        // punctuation always sticks to the previous syllable.
        var firstChar = wordText.charAt(0);
        var isPunct = (firstChar === "," || firstChar === "." ||
                       firstChar === ";" || firstChar === ":" ||
                       firstChar === "!" || firstChar === "?" ||
                       firstChar === "\u2026" || firstChar === "\uFE52" ||
                       firstChar === "\uFE50" || firstChar === "\uFF0C");
        if (currentLineText && !isPunct) currentLineText += " ";
        currentLineText += wordText;

        if (word.phraseBreak) {
            // endTick: use last syllable tick of this word (not first)
            var wordEndTick = word.tick;
            if (word.sylTicks && word.sylTicks.length > 0) {
                wordEndTick = word.sylTicks[word.sylTicks.length - 1].tick;
            }
            var ln = {
                text: currentLineText.trim(),
                sylMap: currentSylMap,
                startTick: currentLineStartTick,
                endTick: wordEndTick,
                sectionEnd: word.sectionEnd || false,
                sectionBar: word.sectionBar || false,
                _jumpReplay: word._jumpReplay || false
            };
            if (word.endChordTick) ln.endChordTick = word.endChordTick;
            lines.push(ln);
            currentLineText = "";
            currentSylMap = [];
            currentLineStartTick = -1;
        }
    }

    if (currentLineText.trim()) {
        var lastWord = words[words.length - 1];
        var lastWordEndTick = lastWord.tick;
        if (lastWord.sylTicks && lastWord.sylTicks.length > 0) {
            lastWordEndTick = lastWord.sylTicks[lastWord.sylTicks.length - 1].tick;
        }
        var lastLn = {
            text: currentLineText.trim(),
            sylMap: currentSylMap,
            startTick: currentLineStartTick,
            endTick: lastWordEndTick,
            sectionEnd: lastWord.sectionEnd || false,
            sectionBar: lastWord.sectionBar || false
        };
        if (lastWord.endChordTick) lastLn.endChordTick = lastWord.endChordTick;
        lines.push(lastLn);
    }

    return lines;
}

// Split lines that are significantly longer than the typical verse length.
// Looks for comma split points near the median line length.
// Rule 6: comma near median = split after comma.
// syllables: optional expanded syllables array for rest-based splitting
function splitLongLines(lines, syllables) {
    // Absolute maximum: no line should exceed this if it has split points
    var MAX_LINE = 70;

    // Calculate median line length in characters (needs 3+ lines)
    var lengths = [];
    for (var i = 0; i < lines.length; i++) {
        if (lines[i].text) lengths.push(lines[i].text.length);
    }

    var median, threshold;
    if (lengths.length >= 3) {
        lengths.sort(function(a, b) { return a - b; });
        median = lengths[Math.floor(lengths.length / 2)];
        threshold = Math.floor(median * 1.3);
        if (threshold > MAX_LINE) {
            threshold = MAX_LINE;
            median = Math.floor(MAX_LINE / 2);
        }
        if (median < 10) return lines;
    } else {
        // Too few lines for median: use absolute max only
        threshold = MAX_LINE;
        median = Math.floor(MAX_LINE / 2);
    }

    var changed = true;
    while (changed) {
        changed = false;
        var result = [];
        for (var li = 0; li < lines.length; li++) {
            var line = lines[li];
            if (!line.text || line.text.length <= threshold) {
                result.push(line);
                continue;
            }

            // Build rest positions from syllables for this line's tick range
            var restPositions = [];
            if (syllables) {
                for (var rsi = 0; rsi < syllables.length; rsi++) {
                    var rs = syllables[rsi];
                    if (rs.tick < line.startTick || rs.tick > line.endTick) continue;
                    var minRestQ = line.text.length > 75 ? 0.25 : 2;
                    if (!rs.restAfter || rs.restDurationQ < minRestQ) continue;
                    if (rs.syllabic !== "end" && rs.syllabic !== "single") continue;
                    // Find the text position of this syllable's tick in the sylMap
                    for (var rmi = 0; rmi < line.sylMap.length; rmi++) {
                        if (line.sylMap[rmi].tick === rs.tick) {
                            // Position AFTER this word (find next space)
                            var afterPos = line.sylMap[rmi].pos;
                            var spaceAfter = line.text.indexOf(" ", afterPos);
                            if (spaceAfter > 0) {
                                restPositions.push({ pos: spaceAfter, restQ: rs.restDurationQ });
                            }
                            break;
                        }
                    }
                }
            }

            var split = findBestSplit(line.text, median, restPositions);
            if (!split) {
                result.push(line);
                continue;
            }

            // Split sylMap between the two halves
            var sylMap1 = [];
            var sylMap2 = [];
            for (var sm = 0; sm < line.sylMap.length; sm++) {
                if (line.sylMap[sm].pos < split.pos) {
                    sylMap1.push(line.sylMap[sm]);
                } else {
                    // Adjust position for second line
                    var moved = {
                        tick: line.sylMap[sm].tick,
                        pos: line.sylMap[sm].pos - split.pos,
                        chord: line.sylMap[sm].chord || null
                    };
                    if (line.sylMap[sm].skipFrom) moved.skipFrom = line.sylMap[sm].skipFrom;
                    sylMap2.push(moved);
                }
            }

            var text1 = split.text1;
            var text2 = split.text2;

            // Get startTick for second line from its first sylMap entry
            var startTick2 = sylMap2.length > 0 ? sylMap2[0].tick : line.endTick;

            var line1 = {
                text: text1,
                sylMap: sylMap1,
                startTick: line.startTick,
                endTick: startTick2,
                sectionEnd: false
            };
            // Lines split by overlong splitting (space or rest) are forced breaks
            // that should not get a comma added by applyStanzaFormatting.
            // Only comma splits correspond to actual phrase boundaries.
            if (split.type === "space" || split.type === "rest") line1._noComma = true;
            result.push(line1);
            result.push({
                text: text2,
                sylMap: sylMap2,
                startTick: startTick2,
                endTick: line.endTick,
                sectionEnd: line.sectionEnd || false
            });
            changed = true;
        }
        lines = result;
    }

    return lines;
}

// Find the best split point in a text near the target length.
// restPositions: optional array of {pos, restQ} for rest-based splitting.
// Returns { pos, text1, text2, type } or null if no good split found.
function findBestSplit(text, targetLen, restPositions) {
    var bestComma = null;
    var bestCommaDist = text.length;

    // Scan for comma splits: ", " followed by text
    for (var i = 1; i < text.length - 1; i++) {
        if (text[i] === ',' && text[i + 1] === ' ') {
            var dist = Math.abs((i + 1) - targetLen);
            if (dist < bestCommaDist) {
                bestCommaDist = dist;
                bestComma = i + 2; // position after ", "
            }
        }
    }

    // Accept split if both halves are at least 25% of the target length
    var minHalf = Math.floor(targetLen * 0.25);

    if (bestComma !== null && bestComma >= minHalf && (text.length - bestComma) >= minHalf) {
        return {
            pos: bestComma,
            text1: text.substring(0, bestComma - 1), // include comma, trim trailing space
            text2: text.substring(bestComma),
            type: "comma"
        };
    }

    // Fallback: split at rest boundaries (word boundary after a musical rest)
    if (restPositions && restPositions.length > 0) {
        var bestRest = null;
        var bestRestScore = -1;
        for (var ri = 0; ri < restPositions.length; ri++) {
            var rp = restPositions[ri];
            if (rp.pos < minHalf || (text.length - rp.pos) < minHalf) continue;
            // Score: prefer higher rest, then closer to target
            var rDist = Math.abs(rp.pos - targetLen);
            var score = rp.restQ * 1000 - rDist;
            if (score > bestRestScore) {
                bestRestScore = score;
                bestRest = rp;
            }
        }
        if (bestRest !== null) {
            // Find the space at or after the rest position to split cleanly
            var splitAt = bestRest.pos;
            // splitAt should point to a space between words
            if (text[splitAt] !== ' ') {
                var nextSpace = text.indexOf(' ', splitAt);
                if (nextSpace > 0 && nextSpace < text.length - minHalf) splitAt = nextSpace;
            }
            if (splitAt > 0 && splitAt < text.length) {
                return {
                    pos: splitAt + 1,
                    text1: text.substring(0, splitAt).replace(/\s+$/, ""),
                    text2: text.substring(splitAt + 1).replace(/^\s+/, ""),
                    type: "rest"
                };
            }
        }
    }

    // Last resort for very long lines: split at the space nearest to midpoint
    if (text.length > 90) {
        var mid = Math.floor(text.length / 2);
        var bestSpace = -1;
        var bestSpaceDist = text.length;
        for (var si = 1; si < text.length - 1; si++) {
            if (text[si] === ' ') {
                var sDist = Math.abs(si - mid);
                if (sDist < bestSpaceDist && si >= minHalf && (text.length - si) >= minHalf) {
                    bestSpaceDist = sDist;
                    bestSpace = si;
                }
            }
        }
        if (bestSpace > 0) {
            return {
                pos: bestSpace + 1,
                text1: text.substring(0, bestSpace),
                text2: text.substring(bestSpace + 1),
                type: "space"
            };
        }
    }

    return null;
}

// Apply stanza formatting to a block of lines:
// Capitalize first letter, commas at mid-stanza ends, period at last line
function applyStanzaFormatting(lines) {
    if (lines.length === 0) return;

    // True when the previous line ended with the stanza marker: this line opens a stanza of its own
    var afterMarker = false;
    for (var i = 0; i < lines.length; i++) {
        var text = lines[i].text;
        if (!text) continue;
        var startsStanza = (i === 0) || afterMarker;
        var hasMarker = _textUtils.endsStanza(text);
        afterMarker = hasMarker;
        if (afterMarker) lines[i].stanzaBreak = true;

        // Convert special punctuation to regular equivalents in output
        // Stanza marker: nothing after strong punctuation, otherwise a comma
        // After a suspension mark (.. ,, ... or their fixed forms) any marker prints as the bare mark
        text = text.replace(/(\.\.\.+|\.\.|,,|\u2026|\uFE52|\uFE50)(\uFF1B|\uFF0C|;;|;)/g, function(all, mark) {
            if (mark === "\u2026" || /^\.{3,}$/.test(mark)) return "\u2026";
            if (mark === ".." || mark === "\uFE52") return ".";
            return ",";
        });
        text = text.replace(/([.!?\u2026])(\uFF1B|;;)/g, "$1").replace(/(\uFF1B|;;)/g, ",");
        text = text.replace(/;/g, ",").replace(/\uFF0C/g, ",");  // semicolons/fullwidth → comma
        text = text.replace(/\uFE50/g, ",");                      // small comma → comma
        text = text.replace(/\uFE52/g, ".");                      // small full stop → period

        // Capitalize first letter of first line
        if (startsStanza) {
            text = text.charAt(0).toUpperCase() + text.substring(1);
        }

        // Lowercase first letter if previous line ends with comma,
        // but only if the word is not intentionally uppercase (e.g. "CAMPFIRE")
        if (!startsStanza) {
            var prevText = lines[i - 1].text;
            var prevLast = prevText ? prevText.charAt(prevText.length - 1) : '';
            if (prevLast === ',') {
                var firstWord = text.split(/\s/)[0];
                var isAllCaps = firstWord.length > 1 && firstWord === firstWord.toUpperCase();
                if (!isAllCaps) {
                    text = text.charAt(0).toLowerCase() + text.substring(1);
                }
            }
        }

        var lastChar = text.charAt(text.length - 1);
        var hasPunctuation = (lastChar === '.' || lastChar === ',' ||
            lastChar === '!' || lastChar === '?' || lastChar === ':' || lastChar === '\u2026');

        if (i < lines.length - 1) {
            // Mid-stanza: add comma only if no punctuation exists
            // Skip comma for lines that were force-split at a plain space
            if (!hasPunctuation && !lines[i]._noComma) {
                text += ',';
            }
        } else {
            // Last line: ensure ends with period
            if (lastChar !== '.' && lastChar !== '!' && lastChar !== '?' && lastChar !== '\u2026' && !(hasMarker && lastChar === ',')) {
                if (lastChar === ',') {
                    text = text.substring(0, text.length - 1) + '.';
                } else {
                    text += '.';
                }
            }
        }

        lines[i].text = text;
    }
}

// Merge short lines (4 words or less) that were split only by silence/duration rules.
// Does NOT merge if the line ends with punctuation or the next starts with uppercase.
function mergeShortLines(lines) {
    var changed = true;
    while (changed) {
        changed = false;
        var result = [];
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            var text = line.text ? line.text.trim() : "";
            var words = text ? text.split(/\s+/) : [];
            var lastChar = text.charAt(text.length - 1);
            var hasPunctuation = ".!?;,\uFF0C".indexOf(lastChar) >= 0;

            if (words.length <= 4 && !hasPunctuation && !line.sectionEnd && i + 1 < lines.length) {
                var nextLine = lines[i + 1];
                var nextText = nextLine.text ? nextLine.text.trim() : "";
                var nextFirstChar = nextText.charAt(0);
                var nextIsCapital = nextFirstChar === nextFirstChar.toUpperCase() &&
                    nextFirstChar !== nextFirstChar.toLowerCase();

                // For very short lines (2 words or less), ignore capital check
                // but only if the next line is also short (to avoid merging with long phrases)
                var nextWords = nextText.split(/\s+/);
                var skipCapitalCheck = words.length <= 2 && nextWords.length <= 4;

                // Don't merge if the result would exceed the PDF printable width
                var mergedLength = text.length + 1 + nextText.length;
                if ((!nextIsCapital || skipCapitalCheck) && nextText && mergedLength <= 80) {
                    // Merge: offset next sylMap positions by current text length + 1
                    var offset = text.length + 1;
                    var mergedSylMap = line.sylMap.slice();
                    for (var sm = 0; sm < nextLine.sylMap.length; sm++) {
                        var entry = {};
                        for (var k in nextLine.sylMap[sm]) entry[k] = nextLine.sylMap[sm][k];
                        entry.pos += offset;
                        mergedSylMap.push(entry);
                    }
                    result.push({
                        text: text + " " + nextText,
                        sylMap: mergedSylMap,
                        startTick: line.startTick,
                        endTick: nextLine.endTick,
                        sectionEnd: nextLine.sectionEnd
                    });
                    i++; // skip next line
                    changed = true;
                    continue;
                }
            }
            result.push(line);
        }
        lines = result;
    }

    // Backward merge: if a line has 1-2 words, merge into the previous line
    changed = true;
    while (changed) {
        changed = false;
        var result2 = [];
        for (var j = 0; j < lines.length; j++) {
            var cur = lines[j];
            var curText = cur.text ? cur.text.trim() : "";
            var curWords = curText ? curText.split(/\s+/) : [];

            var prevLine = result2.length > 0 ? result2[result2.length - 1] : null;
            // A line the singer broke on purpose keeps its break: the semicolon, and the
            // fullwidth comma it is written from, always mean a new line (spec 4.1, 5.3).
            // An ordinary comma is punctuation, not an instruction, and still merges.
            var prevForcedBreak = false;
            if (prevLine && prevLine.text) {
                var prevTrim = prevLine.text.trim();
                var prevEnd = prevTrim.charAt(prevTrim.length - 1);
                prevForcedBreak = prevEnd === ";" || prevEnd === "\uFF0C";
            }

            // A single word is never a line of its own, whatever the break before it says:
            // it is the tail of a melisma or a word the splitter left behind. Two words are
            // a phrase, and a break the singer wrote before them stands.
            var honourBreak = prevForcedBreak && curWords.length > 1;

            if (curWords.length <= 2 && prevLine && !prevLine.sectionEnd && !honourBreak) {
                var prev = prevLine;
                var prevText = prev.text ? prev.text.trim() : "";
                var offset2 = prevText.length + 1;
                var mergedSylMap2 = prev.sylMap.slice();
                for (var sm2 = 0; sm2 < cur.sylMap.length; sm2++) {
                    var entry2 = {};
                    for (var k2 in cur.sylMap[sm2]) entry2[k2] = cur.sylMap[sm2][k2];
                    entry2.pos += offset2;
                    mergedSylMap2.push(entry2);
                }
                result2[result2.length - 1] = {
                    text: prevText + " " + curText,
                    sylMap: mergedSylMap2,
                    startTick: prev.startTick,
                    endTick: cur.endTick,
                    sectionEnd: cur.sectionEnd
                };
                changed = true;
            } else {
                result2.push(cur);
            }
        }
        lines = result2;
    }

    return lines;
}

if (typeof exports !== "undefined") {
    // Auto-wire text-utils in Node.js context
    _textUtils = require("./text-utils");

    exports.buildLinesFromWords = buildLinesFromWords;
    exports.splitLongLines = splitLongLines;
    exports.mergeShortLines = mergeShortLines;
    exports.findPosForTick = findPosForTick;
    exports.applyStanzaFormatting = applyStanzaFormatting;
    exports.setTextUtils = setTextUtils;
    exports.cleanWordText = cleanWordText;
    exports.isLetter = isLetter;
    exports.isSynalephaMarker = isSynalephaMarker;
}
