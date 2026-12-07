// Lyrics Extractor for MuseScore
// Copyright (C) 2026 Manolo Carrasco (do2tis)
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Licensed under the GNU General Public License version 3 or later, with an
// additional attribution requirement under section 7(b): see LICENSE and ATTRIBUTION.md.

// PDF generator for lyrics+chords output
// Generates raw PDF without external libraries
// Shared between MuseScore extension and Node.js CLI

// WinAnsi encoding map for accented characters (code points > 127)
var WIN_ANSI = {
    "\u00c0": 192, "\u00c1": 193, "\u00c2": 194, "\u00c3": 195, "\u00c4": 196,
    "\u00c7": 199, "\u00c8": 200, "\u00c9": 201, "\u00ca": 202, "\u00cb": 203,
    "\u00cc": 204, "\u00cd": 205, "\u00ce": 206, "\u00cf": 207,
    "\u00d1": 209, "\u00d2": 210, "\u00d3": 211, "\u00d4": 212, "\u00d5": 213,
    "\u00d6": 214, "\u00d9": 217, "\u00da": 218, "\u00db": 219, "\u00dc": 220,
    "\u00e0": 224, "\u00e1": 225, "\u00e2": 226, "\u00e3": 227, "\u00e4": 228,
    "\u00e7": 231, "\u00e8": 232, "\u00e9": 233, "\u00ea": 234, "\u00eb": 235,
    "\u00ec": 236, "\u00ed": 237, "\u00ee": 238, "\u00ef": 239,
    "\u00f1": 241, "\u00f2": 242, "\u00f3": 243, "\u00f4": 244, "\u00f5": 245,
    "\u00f6": 246, "\u00f9": 249, "\u00fa": 250, "\u00fb": 251, "\u00fc": 252,
    "\u2019": 146, "\u201c": 147, "\u201d": 148, "\u2026": 133,
    "\u00bf": 191, "\u00a1": 161, "\u00ab": 171, "\u00bb": 187
};

// Musicl accidentals are drawn by an embedded Type3 font: the base-14 fonts have no
// glyph for them in any encoding. Each one maps to a character code in that font.
var ACCIDENTAL_CODES = {
    "\u266d": 1,
    "\u266f": 2,
    "\u266e": 3
};

// Type3 glyph programs, in a 1000-unit em (the font matrix scales by 0.001). Every
// glyph declares the same advance as a Courier character, 600 units, so a chord line
// keeps its alignment with the lyric line under it whatever the font size.
var ACCIDENTAL_GLYPHS = [
    // 1: flat, as the text fonts draw it: a short stem with a hollow bowl that swells
    // to the right and tapers to a point at the foot of the stem. The bowl is one
    // filled path whose outer and inner edges meet at that point, so the counter is
    // the gap left between its inner edge and the stem.
    "600 0 d0\n" +
    "152 -25 43 650 re f\n" +
    "195 340 m 420 315 465 120 203 -25 c 345 130 318 235 195 245 c f\n",
    // 2: sharp, two stems crossed by two rising beams
    "600 0 d0\n" +
    "180 -70 42 690 re f\n" +
    "372 -70 42 690 re f\n" +
    "105 130 m 495 185 l 495 248 l 105 193 l f\n" +
    "105 340 m 495 395 l 495 458 l 105 403 l f\n",
    // 3: natural, a stem down on the left and up on the right, joined by two beams
    "600 0 d0\n" +
    "185 -60 45 540 re f\n" +
    "350 40 45 540 re f\n" +
    "185 100 m 395 140 l 395 205 l 185 165 l f\n" +
    "185 300 m 395 340 l 395 405 l 185 365 l f\n"
];

// Characters with no WinAnsi code and no glyph of their own, written with a plain
// spelling the base fonts can print. Accidentals appear here as a fallback for any
// path that draws text without the accidental font; each replacement is one
// character wide, so the chord line stays aligned with the lyric line below it.
var PLAIN_SPELLING = {
    "♭": "b",  // musical flat
    "♯": "#",  // musical sharp
    "♮": "n",  // musical natural
    "–": "-",  // en dash
    "—": "-",  // em dash
    " ": " "   // no-break space
};

// Escape string for PDF text operator, encoding to WinAnsi
function escPdfString(str) {
    var out = "";
    for (var i = 0; i < str.length; i++) {
        var ch = str[i];
        if (PLAIN_SPELLING[ch]) ch = PLAIN_SPELLING[ch];
        if (ch === "(" || ch === ")" || ch === "\\") {
            out += "\\" + ch;
        } else if (WIN_ANSI[ch]) {
            out += "\\" + WIN_ANSI[ch].toString(8).padStart(3, "0");
        } else {
            var code = ch.charCodeAt(0);
            if (code >= 32 && code <= 126) {
                out += ch;
            } else if (code > 126 && code <= 255) {
                out += "\\" + code.toString(8).padStart(3, "0");
            } else {
                out += "?";
            }
        }
    }
    return out;
}

// Emit the show-text operators for a string, switching to the accidental font for the
// characters the text font cannot print, then back to the text font.
// fontRes: resource name of the text font, accRes: resource name of the Type3 font.
// Without accRes the plain spellings of escPdfString are used instead.
function showTextOps(text, fontRes, size, accRes) {
    if (!accRes) return "(" + escPdfString(text) + ") Tj\n";

    var ops = "";
    var run = "";
    for (var i = 0; i < text.length; i++) {
        var code = ACCIDENTAL_CODES[text[i]];
        if (code === undefined) {
            run += text[i];
            continue;
        }
        if (run) { ops += "(" + escPdfString(run) + ") Tj\n"; run = ""; }
        ops += "/" + accRes + " " + size + " Tf\n";
        ops += "(\\" + ("00" + code.toString(8)).slice(-3) + ") Tj\n";
        ops += "/" + fontRes + " " + size + " Tf\n";
    }
    if (run) ops += "(" + escPdfString(run) + ") Tj\n";
    return ops;
}

// Fretboard rendering: imported from fretboard-renderer.js
var FretboardRenderer;
if (typeof require !== "undefined") {
    FretboardRenderer = require("./fretboard-renderer");
}
// In QML, FretboardRenderer is set via setFretboardRenderer() below
function setFretboardRenderer(mod) { FretboardRenderer = mod; }

// Zero-width space marker: prefixed by the formatter to chord lines.
// Detect and strip it to identify chord lines without heuristic guessing.
var CHORD_LINE_MARKER = "\u200B";

function isChordLine(line) {
    return line.length > 0 && line.charAt(0) === CHORD_LINE_MARKER;
}

// Chords, and the annotations that share their line. Courier advances 0.6 em per character,
// which is what lets a run be placed by counting columns rather than measuring text.
var CHORD_RGB = "0.298 0.686 0.314";
var ANNOTATION_RGB = "0.85 0.45 0.10";
var COURIER_WIDTH = 0.6;

// Split a chord line into runs to be drawn in one colour each. A braced run is an annotation,
// which the extractor wrapped so that everything reading this line back can tell words from a
// harmony. Here the colour says it instead, so each brace is drawn as a space rather than
// dropped: taking the two characters out would pull the rest of the line two columns left and
// the chords would no longer sit over their syllables.
function splitAnnotations(text) {
    var runs = [];
    var i = 0;
    while (i < text.length) {
        var open = text.indexOf("{", i);
        if (open < 0) {
            runs.push({ col: i, text: text.substring(i), isText: false });
            break;
        }
        var close = text.indexOf("}", open);
        if (close < 0) {
            runs.push({ col: i, text: text.substring(i), isText: false });
            break;
        }
        if (open > i) runs.push({ col: i, text: text.substring(i, open), isText: false });
        runs.push({ col: open, text: " " + text.substring(open + 1, close) + " ", isText: true });
        i = close + 1;
    }
    return runs;
}

function stripMarker(line) {
    return (line.charAt(0) === CHORD_LINE_MARKER) ? line.substring(1) : line;
}

// A chord line with no words under it (an intro, an interlude) split into lines of at most
// maxChars, between two chords and never inside an annotation, so a column narrower than the
// progression can still hold it. The lines come out as even as the chords allow. Null when a
// single chord or annotation is wider than maxChars.
function wrapChordLine(line, maxChars) {
    var text = stripMarker(line).replace(/\s+$/, "");
    if (text.length <= maxChars) return [line];
    var breaks = [];
    var depth = 0;
    for (var i = 1; i < text.length; i++) {
        var ch = text.charAt(i - 1);
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
        if (depth === 0 && /\s/.test(ch) && !/\s/.test(text.charAt(i))) breaks.push(i);
    }
    function split(limit) {
        var out = [], start = 0;
        while (text.length - start > limit) {
            var cut = -1;
            for (var b = 0; b < breaks.length; b++) {
                if (breaks[b] <= start) continue;
                if (text.substring(start, breaks[b]).replace(/\s+$/, "").length > limit) break;
                cut = breaks[b];
            }
            if (cut < 0) return null;
            out.push(text.substring(start, cut).replace(/\s+$/, ""));
            start = cut;
        }
        out.push(text.substring(start));
        return out;
    }
    var fewest = split(maxChars);
    if (!fewest) return null;
    for (var limit = Math.ceil(text.length / fewest.length); limit < maxChars; limit++) {
        var even = split(limit);
        if (even && even.length === fewest.length) { fewest = even; break; }
    }
    return fewest.map(function (t) { return CHORD_LINE_MARKER + t; });
}

// The rule above orphan lyrics: dashes and blanks only, drawn rather than typeset.
// Checked before section labels, whose pattern ("- NAME -") a rule also satisfies.
function isRuleLine(line) {
    if (!/^[-\s]+$/.test(line) || line.trim() === "") return false;
    return line.replace(/[^-]/g, "").length >= 8;
}

// A4 page dimensions in points
var PAGE_W = 595;
var PAGE_H = 842;
var MARGIN_L = 50;
var MARGIN_R = 50;
var MARGIN_T = 45;
var MARGIN_B = 20;

// The sheets are read on a tablet as often as they are printed, and a tablet is not shaped
// like a sheet of paper: an A4 shown on one leaves a band of nothing down each side. So a
// format is a proportion, the one of the screen it is read on, and only A4 is a size.
//
// A tablet page is given the margins of a screen rather than those a printer needs. The right
// side keeps 7pt because the credit the licence asks for is written sideways there, in the
// strip `credit` points at, and 36pt above leave the group name its line with room to spare.
var NUMBER_GUTTER = 18;   // the numbers are drawn 15pt to the left of the words
var MAX_FONT_REDUCTION = 5;   // 11pt down to 6, the smallest a sheet is still read at
var COLUMN_GAP = 24;  // between two columns, wide enough for the numbers of the second
var PAGE_FORMATS = {
    a4: { w: PAGE_W, h: PAGE_H, ml: MARGIN_L, mr: MARGIN_R, mt: MARGIN_T, mb: MARGIN_B, credit: 10 },
    // MuseScore's ipad-a4 style, 6.14 by 8.18 inches
    ipad: { ratio: 6.14 / 8.18, ml: 4, mr: 7, mt: 36, mb: MARGIN_B, credit: 6 },
    // What a plain Android tablet is: a Lenovo P11 and its 2000 by 1200 screen
    tablet: { ratio: 1200 / 2000, ml: 4, mr: 7, mt: 36, mb: MARGIN_B, credit: 6 }
};

// The page a format asks for, in points.
//
// A4 is a sheet of paper and keeps its size. A tablet format is that same sheet reshaped, not
// shrunk: it keeps the height of an A4 and takes its width from the proportion of the screen.
// So a page holds the lines a page has always held, the words are the size they have always
// been, and what changes is the band of nothing a 4:3 or 5:3 screen leaves down the sides.
function resolvePage(name, lineNumbers) {
    var fmt = PAGE_FORMATS[String(name || "a4").toLowerCase()] || PAGE_FORMATS.a4;
    var page = { ml: fmt.ml, mr: fmt.mr, mt: fmt.mt, mb: fmt.mb, credit: fmt.credit };
    if (lineNumbers && page.ml < NUMBER_GUTTER) page.ml = NUMBER_GUTTER;

    page.h = fmt.h || PAGE_H;
    page.w = fmt.w || Math.round(page.h * fmt.ratio);
    return page;
}
// Credit printed sideways along the right edge of every page
var CREDIT_TEXT = "Lyrics Extractor for MuseScore © M.Carrasco (do2tis)";
var CREDIT_PT = 5;
var CREDIT_RGB = "0.75 0.75 0.75";

var FONT_SIZE_CHORD = 11;
var FONT_SIZE_LYRIC = 11;
var FONT_SIZE_TITLE = 18;
var FONT_SIZE_GROUP = 8;
var LINE_HEIGHT = 13;
var CHORD_TO_LYRIC_GAP = 9;  // tight gap between chord line and its lyric line
var STANZA_GAP = 10;
var TITLE_GAP = 16;
var TITLE_CAPS_WIDTH = 0.72;  // Helvetica-Bold capitals advance about 0.72 em on average

// Append the credit line, rotated 90 degrees and centred on the right edge.
// Courier advances 0.6em per character, so the run is 0.6 * size * length long.
function _appendCredit(buf, fMap, page) {
    var x = page.w - page.credit;
    var y = (page.h - CREDIT_TEXT.length * CREDIT_PT * 0.6) / 2;

    buf += "BT\n/" + fMap["Courier"] + " " + CREDIT_PT + " Tf\n";
    buf += CREDIT_RGB + " rg\n";
    buf += "0 1 -1 0 " + x.toFixed(1) + " " + y.toFixed(1) + " Tm\n";
    buf += "(" + escPdfString(CREDIT_TEXT) + ") Tj\nET\n";
    return buf;
}

// Generate PDF from text output
// options: { header: string, footer: string, onePage: boolean, lineNumbers: boolean,
//            page: "a4" | "ipad" | "tablet", columns: "1" | "2" | "auto" }
function generatePdf(textOutput, options) {
    options = options || {};
    var lines = textOutput.split("\n");

    // Remove trailing empty lines
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
        lines.pop();
    }

    // The page this sheet is drawn on. These shadow the A4 constants of the module, so the
    // rest of the function goes on reading the same names.
    var page = resolvePage(options.page, options.lineNumbers);
    var PAGE_W = page.w, PAGE_H = page.h;
    var MARGIN_L = page.ml, MARGIN_R = page.mr, MARGIN_T = page.mt, MARGIN_B = page.mb;

    // Calculate diagram header height if diagrams exist
    var diagramHeaderHeight = 0;
    var FR = FretboardRenderer; // shorthand
    if (options.fretDiagrams && options.fretDiagrams.length > 0) {
        diagramHeaderHeight = FR ? FR.DIAGRAM_HEADER_HEIGHT : 64;
    }

    // Lay the sheet out at this size and spacing, in one or two columns, and return the pages
    // it took, or null when a line is too wide for the column it would go in.
    //
    // This is the only description of the layout there is. What fits in one page is
    // decided by running it and counting what comes back, never by adding up what the
    // lines are expected to cost: that was a second description of the same thing, and it
    // drifted, so a song asked to fit in one page came out in two with a line on its own.
    var allLines = lines;
    function layout(scale, gapScale, actualMarginB, columns) {
        columns = columns || 1;
        var lines = allLines;
        var scaledLineHeight = LINE_HEIGHT * scale;
        var scaledChordGap = CHORD_TO_LYRIC_GAP * scale;
        var scaledStanzaGap = STANZA_GAP * scale * gapScale;
        var scaledFontChord = FONT_SIZE_CHORD * scale;
        var scaledFontLyric = FONT_SIZE_LYRIC * scale;
        var scaledFontTitle = FONT_SIZE_TITLE * scale;
        var scaledFontSection = FONT_SIZE_LYRIC * scale;
        var scaledSectionGap = 4 * scale * gapScale;
        // The gap under the title is spacing like any other, but it never shrinks below the
        // height of the label that follows it: tightened further, the title was drawn over it
        var scaledTitleGap = Math.max(TITLE_GAP * scale * gapScale,
            scaledFontSection + 2 * scale - scaledSectionGap);

        var columnWidth = (PAGE_W - MARGIN_L - MARGIN_R - (columns - 1) * COLUMN_GAP) / columns;

        // Build pages: each page is an array of draw commands
        var pages = [];
        var currentPage = [];
        var y = PAGE_H - MARGIN_T; // Start at top, no pre-reservation for diagrams

        function newPage() {
            if (currentPage.length > 0) pages.push(currentPage);
            currentPage = [];
            y = PAGE_H - MARGIN_T; // Reset to top on new page
        }

        // The title and the diagrams under it, across the whole page
        var body = 0;
        while (body < lines.length && lines[body].trim() === "") {
            y -= scaledStanzaGap;
            body++;
        }
        var titleText = body < lines.length
            ? lines[body].trim().replace(/^====\s*/, "").replace(/\s*====\s*$/, "") : "";
        if (titleText === titleText.toUpperCase() && titleText.length > 0 && !isChordLine(titleText)) {
            // The header sits right aligned just above the top margin. A title long enough to
            // reach under it goes down until its capitals, accents included, are well clear of it
            if (options.header) {
                var groupSize = FONT_SIZE_GROUP * scale;
                var headerLeft = PAGE_W - MARGIN_R - options.header.length * groupSize * 0.5;
                var titleRight = MARGIN_L + titleText.length * scaledFontTitle * TITLE_CAPS_WIDTH;
                if (titleRight > headerLeft - 6) {
                    var headerBottom = PAGE_H - MARGIN_T + groupSize + 4 - groupSize * 0.25;
                    y = Math.min(y, headerBottom - 8 - scaledFontTitle * 0.92);
                }
            }
            currentPage.push({
                type: "text", x: MARGIN_L, y: y,
                font: "Helvetica-Bold", size: scaledFontTitle,
                color: "0 0 0", text: titleText
            });
            y -= scaledTitleGap;
            body++;

            // Render fretboard diagrams after title, before lyrics
            if (FR && options.fretDiagrams && options.fretDiagrams.length > 0) {
                y -= 4; // extra gap between title and diagrams
                var cmds = FR.placeDiagrams(options.fretDiagrams, MARGIN_L, y, PAGE_W - MARGIN_R);
                for (var di = 0; di < cmds.length; di++) currentPage.push(cmds[di]);
                y -= diagramHeaderHeight;
            }
        }

        // A line wider than its column is never wrapped or clipped: the layout is refused. Only
        // the chords of an intro or an interlude, with no words to keep them over, go on to a
        // second line
        if (columns > 1) {
            var maxChars = Math.floor(columnWidth / (scaledFontLyric * COURIER_WIDTH));
            var wrapped = lines.slice(0, body);
            for (var ci = body; ci < lines.length; ci++) {
                var next = lines[ci + 1];
                var alone = isChordLine(lines[ci]) && !(next !== undefined && next.trim() !== "" && !isChordLine(next));
                var parts = alone ? wrapChordLine(lines[ci], maxChars) : null;
                if (parts) wrapped.push.apply(wrapped, parts);
                else wrapped.push(lines[ci]);
            }
            lines = wrapped;
            for (var wi = body; wi < lines.length; wi++) {
                if (/^-\s+(.+?)\s+-$/.test(lines[wi].trim()) || isRuleLine(lines[wi])) continue;
                var chars = stripMarker(lines[wi]).replace(/\s+$/, "").length;
                if (chars * scaledFontLyric * COURIER_WIDTH > columnWidth) return null;
            }
        }

        // Pre-count lyric lines to know the width needed for right-aligned numbering
        var totalLyricLines = 0;
        if (options.lineNumbers) {
            for (var pi = body; pi < lines.length; pi++) {
                var pl = lines[pi];
                if (pl.trim() === "") continue;
                if (pl.trim().match(/^-\s+(.+?)\s+-$/)) continue;
                if (isChordLine(pl)) continue;
                totalLyricLines++;
            }
        }
        var lineNumberWidth = totalLyricLines >= 100 ? 3 : (totalLyricLines >= 10 ? 2 : 1);

        // What line i draws with its top at y, in a column from x to right, and how far down
        // it moves the pen. A blank line is only the gap between two stanzas.
        function drawLine(i, x, right, y, number) {
            var line = lines[i];
            if (line.trim() === "") return { cmds: [], height: scaledStanzaGap, blank: true };

            if (isRuleLine(line)) {
                var ruleY = y + scaledFontLyric / 3;
                return { height: scaledLineHeight, cmds: [{
                    type: "line", x1: x, y1: ruleY, x2: right, y2: ruleY,
                    width: 0.5, color: "0.75 0.75 0.75"
                }] };
            }

            var sectionMatch = line.trim().match(/^-\s+(.+?)\s+-$/);
            if (sectionMatch) {
                return { height: scaledSectionGap + scaledLineHeight, cmds: [{
                    type: "text", x: x, y: y - scaledSectionGap,
                    font: "Helvetica-Bold", size: scaledFontSection,
                    color: "0.3 0.3 0.3", text: sectionMatch[1]
                }] };
            }

            var isChord = isChordLine(line);
            var nextIsLyric = (i + 1 < lines.length) && lines[i + 1].trim() !== "" && !isChordLine(lines[i + 1]);
            var gap = (isChord && nextIsLyric) ? scaledChordGap : scaledLineHeight;
            var cmds = [];

            if (isChord) {
                var runs = splitAnnotations(stripMarker(line));
                for (var r = 0; r < runs.length; r++) {
                    cmds.push({
                        type: "text",
                        x: x + runs[r].col * scaledFontChord * COURIER_WIDTH,
                        y: y,
                        font: "Courier", size: scaledFontChord,
                        color: runs[r].isText ? ANNOTATION_RGB : CHORD_RGB,
                        text: runs[r].text
                    });
                }
                return { cmds: cmds, height: gap };
            }

            // Add line numbers for lyrics when option is enabled
            if (options.lineNumbers) {
                // Right-align: pad with leading spaces to lineNumberWidth so the
                // last digit always sits at the same column.
                var numberText = number.toString();
                while (numberText.length < lineNumberWidth) numberText = " " + numberText;
                // Position number in the left margin, outside the text flow
                cmds.push({
                    type: "text", x: x - 15, y: y,
                    font: "Courier", size: scaledFontLyric - 2,
                    color: "0.6 0.6 0.6", text: numberText
                });
            }
            cmds.push({
                type: "text", x: x, y: y,
                font: "Courier", size: scaledFontLyric,
                color: "0 0 0", text: line
            });
            return { cmds: cmds, height: gap, numbered: true };
        }

        // Where the pen goes: down the column, then across to the next one, then a new page
        var column = 0;
        var columnTop = y;
        var lineNumber = 1;
        var bodyTop = y;

        function columnX() {
            return MARGIN_L + column * (columnWidth + COLUMN_GAP);
        }

        function nextColumn() {
            column++;
            if (column >= columns) {
                column = 0;
                newPage();
            }
            // The first page starts its columns under the title, the others at the top
            y = columnTop = (pages.length === 0) ? bodyTop : PAGE_H - MARGIN_T;
        }

        // Draw lines from..to-1 down the current column. Stanza gaps at the top of a column are
        // dropped, and a run too long for what is left of the column carries on in the next.
        function drawRun(from, to) {
            for (var i = from; i < to; i++) {
                var probe = drawLine(i, 0, 0, 0, 0);
                if (probe.blank) {
                    if (columns === 1 || y !== columnTop) y -= probe.height;
                    continue;
                }
                if (y - probe.height < actualMarginB) {
                    if (columns === 1) newPage();
                    else nextColumn();
                }
                var x = columnX();
                var drawn = drawLine(i, x, x + columnWidth, y, lineNumber);
                for (var c = 0; c < drawn.cmds.length; c++) currentPage.push(drawn.cmds[c]);
                if (drawn.numbered) lineNumber++;
                y -= drawn.height;
            }
        }

        if (columns === 1) {
            drawRun(body, lines.length);
        } else {
            // Blocks start at a section label or at a stanza gap, and are kept whole
            var starts = [body];
            for (var bi = body + 1; bi < lines.length; bi++) {
                var bl = lines[bi];
                var isStart = /^-\s+(.+?)\s+-$/.test(bl.trim()) || (bl.trim() === "" && lines[bi - 1].trim() !== "");
                if (isStart) starts.push(bi);
            }
            starts.push(lines.length);

            // Height of a run of blocks starting at the top of a column
            function runHeight(from, to) {
                var h = 0, atTop = true;
                for (var i = from; i < to; i++) {
                    var probe = drawLine(i, 0, 0, 0, 0);
                    if (probe.blank && atTop) continue;
                    atTop = false;
                    h += probe.height;
                }
                return h;
            }

            // On one page the columns are balanced: the split between blocks that leaves the
            // taller column shortest
            var room = bodyTop - actualMarginB;
            var best = -1, bestHeight = Infinity;
            for (var k = 1; k < starts.length - 1; k++) {
                var h = Math.max(runHeight(starts[0], starts[k]), runHeight(starts[k], lines.length));
                if (h < bestHeight) { best = k; bestHeight = h; }
            }
            if (best > 0 && bestHeight <= room && columns === 2) {
                drawRun(starts[0], starts[best]);
                column = 1;
                y = columnTop = bodyTop;
                drawRun(starts[best], lines.length);
            } else {
                // Longer than a page: fill each column in turn, a block moving on whole to the
                // next column when it does not fit in what is left of this one
                for (var b = 0; b + 1 < starts.length; b++) {
                    var blockHeight = runHeight(starts[b], starts[b + 1]);
                    if (y !== columnTop && y - blockHeight < actualMarginB) nextColumn();
                    drawRun(starts[b], starts[b + 1]);
                }
            }
        }

        // Flush last page
        if (currentPage.length > 0) pages.push(currentPage);

        return pages;
    }

    // The least compression that comes out as one page in this many columns, or null. The size
    // of the words is held as long as it can be: at each size the spacing is tightened first,
    // and only when none of it is enough does the size come down a point, because a reader
    // minds the words more than the air between the stanzas.
    var GAP_STEPS = [1.0, 0.7, 0.5, 0.3];
    var SPREAD_STEPS = [1.8, 1.5, 1.25];
    function fitOnePage(columns) {
        for (var reduce = 0; reduce <= MAX_FONT_REDUCTION; reduce++) {
            var trySize = (FONT_SIZE_LYRIC - reduce) / FONT_SIZE_LYRIC;
            for (var gi = 0; gi < GAP_STEPS.length; gi++) {
                var candidate = layout(trySize, GAP_STEPS[gi], MARGIN_B, columns);
                if (candidate && candidate.length <= 1) {
                    // A page with room to spare spreads the stanzas a little, and the words
                    // move down from the title rather than stacking under it
                    for (var si = 0; gi === 0 && si < SPREAD_STEPS.length; si++) {
                        var spread = layout(trySize, SPREAD_STEPS[si], MARGIN_B, columns);
                        if (spread && spread.length <= 1) { candidate = spread; break; }
                    }
                    return { pages: candidate, scale: trySize, squeezed: reduce > 0 || gi > 0 };
                }
            }
        }
        return null;
    }

    // Two columns are asked for, or taken when they fit: a song of short verses otherwise
    // leaves the right half of the page empty. Auto takes them only for a song one column has
    // to squeeze or spread over pages, when they hold it at letters no smaller than one column
    // would, and never when a line is too wide. A song that fits as it is keeps its one column.
    var columnsAsked = String(options.columns || "1").toLowerCase();
    var scale = 1;
    var pages;
    if (options.onePage) {
        var fit = null;
        if (columnsAsked === "2") {
            fit = fitOnePage(2) || fitOnePage(1);
        } else if (columnsAsked === "auto") {
            var one = fitOnePage(1), two = fitOnePage(2);
            fit = (two && (!one || (one.squeezed && two.scale >= one.scale))) ? two : one;
        } else {
            fit = fitOnePage(1);
        }
        if (fit) {
            pages = fit.pages;
            scale = fit.scale;
        } else {
            // A song too long for the smallest size is drawn at that size and runs on: it is
            // never made to fit by cutting it
            scale = (FONT_SIZE_LYRIC - MAX_FONT_REDUCTION) / FONT_SIZE_LYRIC;
            var lastGap = GAP_STEPS[GAP_STEPS.length - 1];
            pages = (columnsAsked !== "1" && layout(scale, lastGap, MARGIN_B, 2)) ||
                layout(scale, lastGap, MARGIN_B, 1);
        }
    } else {
        var single = layout(scale, 1, MARGIN_B, 1);
        var wantTwo = columnsAsked === "2" || (columnsAsked === "auto" && single.length > 1);
        pages = (wantTwo && layout(scale, 1, MARGIN_B, 2)) || single;
    }
    var scaledFontGroup = FONT_SIZE_GROUP * scale;

    // Header (right-aligned at top of every page)
    if (options.header) {
        for (var hi = 0; hi < pages.length; hi++) {
            pages[hi].push({
                type: "text-right", x: PAGE_W - MARGIN_R, y: PAGE_H - MARGIN_T + scaledFontGroup + 4,
                font: "Helvetica-Oblique", size: scaledFontGroup,
                color: "0.5 0.5 0.5", text: options.header
            });
        }
    }

    // Footer (centered at bottom of every page, with separator line above)
    if (options.footer) {
        var footerY = 10;
        var lineY = footerY + scaledFontGroup + 1;
        for (var fi = 0; fi < pages.length; fi++) {
            pages[fi].push({
                type: "line",
                x1: MARGIN_L / 2, y1: lineY,
                x2: PAGE_W - 10, y2: lineY,
                width: 0.25,
                color: "0.75 0.75 0.75"
            });
            pages[fi].push({
                type: "text-center", x: PAGE_W / 2, y: footerY,
                font: "Helvetica-Oblique", size: scaledFontGroup,
                color: "0.65 0.65 0.65", text: options.footer
            });
        }
    }
    if (pages.length === 0) pages.push([]);

    // Build PDF objects
    var objects = [];
    var objOffsets = [];

    function addObj(content) {
        var num = objects.length + 1;
        objects.push(content);
        return num;
    }

    // 1: Catalog
    var catalogNum = addObj(null); // placeholder
    // 2: Pages
    var pagesNum = addObj(null); // placeholder
    // 3: Font Courier
    var fontCourierNum = addObj(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>"
    );
    // 4: Font Helvetica
    var fontHelvNum = addObj(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
    );
    // 5: Font Helvetica-Bold
    var fontHelvBoldNum = addObj(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"
    );
    // 6: Font Helvetica-Oblique
    var fontHelvObliqueNum = addObj(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>"
    );

    // 7+: accidental font. A Type3 font carries its glyphs as content streams, so the
    // flat, sharp and natural signs are drawn rather than taken from a font file, and
    // nothing has to be embedded or shipped with the extension.
    var glyphNums = [];
    for (var g = 0; g < ACCIDENTAL_GLYPHS.length; g++) {
        glyphNums.push(addObj(
            "<< /Length " + ACCIDENTAL_GLYPHS[g].length + " >>\nstream\n" +
            ACCIDENTAL_GLYPHS[g] + "endstream"
        ));
    }
    var fontAccNum = addObj(
        "<< /Type /Font /Subtype /Type3" +
        " /FontBBox [0 -70 500 740]" +
        " /FontMatrix [0.001 0 0 0.001 0 0]" +
        " /CharProcs << /flat " + glyphNums[0] + " 0 R /sharp " + glyphNums[1] +
        " 0 R /natural " + glyphNums[2] + " 0 R >>" +
        " /Encoding << /Type /Encoding /Differences [1 /flat /sharp /natural] >>" +
        " /FirstChar 1 /LastChar 3 /Widths [600 600 600]" +
        " /Resources << >> >>"
    );

    var fontMap = {
        "Courier": "F1",
        "Helvetica": "F2",
        "Helvetica-Bold": "F3",
        "Helvetica-Oblique": "F4"
    };
    var ACC_RES = "F5";
    var resources = "<< /Font << /F1 " + fontCourierNum + " 0 R /F2 " +
        fontHelvNum + " 0 R /F3 " + fontHelvBoldNum + " 0 R /F4 " +
        fontHelvObliqueNum + " 0 R /F5 " + fontAccNum + " 0 R >> >>";

    // Create page objects and content streams
    var pageNums = [];
    for (var p = 0; p < pages.length; p++) {
        var cmds = pages[p];
        var stream = "";
        for (var c = 0; c < cmds.length; c++) {
            var cmd = cmds[c];
            if (cmd.type === "text" || cmd.type === "text-right" || cmd.type === "text-center") {
                var textX = cmd.x;
                if (cmd.type === "text-right") {
                    var approxWidth = cmd.text.length * cmd.size * 0.5;
                    textX = cmd.x - approxWidth;
                } else if (cmd.type === "text-center") {
                    var approxWidth = cmd.text.length * cmd.size * 0.5;
                    textX = cmd.x - approxWidth / 2;
                }
                stream += "BT\n";
                stream += "/" + fontMap[cmd.font] + " " + cmd.size + " Tf\n";
                stream += cmd.color + " rg\n";
                stream += textX.toFixed(1) + " " + cmd.y.toFixed(1) + " Td\n";
                stream += showTextOps(cmd.text, fontMap[cmd.font], cmd.size, ACC_RES);
                stream += "ET\n";
            } else if (cmd.type === "line") {
                stream += cmd.width + " w\n";
                stream += (cmd.color || "0.6 0.6 0.6") + " RG\n";
                stream += cmd.x1 + " " + cmd.y1.toFixed(1) + " m " +
                    cmd.x2 + " " + cmd.y2.toFixed(1) + " l S\n";
            } else if (cmd.type === "fretboard" && FR) {
                stream += FR.renderFretDiagram(cmd.diagram, cmd.x, cmd.y, escPdfString, {
                    accidentalFont: ACC_RES,
                    showTextOps: showTextOps
                });
            }
        }

        stream = _appendCredit(stream, fontMap, page);

        var streamNum = addObj(
            "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream"
        );
        var pageNum = addObj(
            "<< /Type /Page /Parent " + pagesNum + " 0 R " +
            "/MediaBox [0 0 " + PAGE_W + " " + PAGE_H + "] " +
            "/Contents " + streamNum + " 0 R " +
            "/Resources " + resources + " >>"
        );
        pageNums.push(pageNum);
    }

    // Fill in catalog and pages
    objects[catalogNum - 1] = "<< /Type /Catalog /Pages " + pagesNum + " 0 R >>";
    var kids = pageNums.map(function(n) { return n + " 0 R"; }).join(" ");
    objects[pagesNum - 1] = "<< /Type /Pages /Kids [" + kids + "] /Count " + pages.length + " >>";

    // Serialize PDF
    var pdf = "%PDF-1.4\n";
    for (var o = 0; o < objects.length; o++) {
        objOffsets.push(pdf.length);
        pdf += (o + 1) + " 0 obj\n" + objects[o] + "\nendobj\n";
    }

    // Xref table
    var xrefOffset = pdf.length;
    pdf += "xref\n0 " + (objects.length + 1) + "\n";
    pdf += "0000000000 65535 f \n";
    for (var x = 0; x < objOffsets.length; x++) {
        pdf += objOffsets[x].toString().padStart(10, "0") + " 00000 n \n";
    }

    // Trailer
    pdf += "trailer\n<< /Size " + (objects.length + 1) + " /Root " + catalogNum + " 0 R >>\n";
    pdf += "startxref\n" + xrefOffset + "\n%%EOF\n";

    return pdf;
}

if (typeof exports !== "undefined") {
    exports.generatePdf = generatePdf;
    exports.isChordLine = isChordLine;
    exports.splitAnnotations = splitAnnotations;
    exports.wrapChordLine = wrapChordLine;
    exports.escPdfString = escPdfString;
    exports.setFretboardRenderer = setFretboardRenderer;
}
