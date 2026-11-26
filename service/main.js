// service/main.ts
import http from "node:http";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

// node_modules/jsonc-parser/lib/esm/impl/scanner.js
function createScanner(text, ignoreTrivia = false) {
  const len = text.length;
  let pos = 0, value = "", tokenOffset = 0, token = 16, lineNumber = 0, lineStartOffset = 0, tokenLineStartOffset = 0, prevTokenLineStartOffset = 0, scanError = 0;
  function scanHexDigits(count, exact) {
    let digits = 0;
    let value = 0;
    while (digits < count || !exact) {
      let ch = text.charCodeAt(pos);
      if (ch >= 48 && ch <= 57) {
        value = value * 16 + ch - 48;
      } else if (ch >= 65 && ch <= 70) {
        value = value * 16 + ch - 65 + 10;
      } else if (ch >= 97 && ch <= 102) {
        value = value * 16 + ch - 97 + 10;
      } else {
        break;
      }
      pos++;
      digits++;
    }
    if (digits < count) {
      value = -1;
    }
    return value;
  }
  function setPosition(newPosition) {
    pos = newPosition;
    value = "";
    tokenOffset = 0;
    token = 16;
    scanError = 0;
  }
  function scanNumber() {
    let start = pos;
    if (text.charCodeAt(pos) === 48) {
      pos++;
    } else {
      pos++;
      while (pos < text.length && isDigit(text.charCodeAt(pos))) {
        pos++;
      }
    }
    if (pos < text.length && text.charCodeAt(pos) === 46) {
      pos++;
      if (pos < text.length && isDigit(text.charCodeAt(pos))) {
        pos++;
        while (pos < text.length && isDigit(text.charCodeAt(pos))) {
          pos++;
        }
      } else {
        scanError = 3;
        return text.substring(start, pos);
      }
    }
    let end = pos;
    if (pos < text.length && (text.charCodeAt(pos) === 69 || text.charCodeAt(pos) === 101)) {
      pos++;
      if (pos < text.length && text.charCodeAt(pos) === 43 || text.charCodeAt(pos) === 45) {
        pos++;
      }
      if (pos < text.length && isDigit(text.charCodeAt(pos))) {
        pos++;
        while (pos < text.length && isDigit(text.charCodeAt(pos))) {
          pos++;
        }
        end = pos;
      } else {
        scanError = 3;
      }
    }
    return text.substring(start, end);
  }
  function scanString() {
    let result = "", start = pos;
    while (true) {
      if (pos >= len) {
        result += text.substring(start, pos);
        scanError = 2;
        break;
      }
      const ch = text.charCodeAt(pos);
      if (ch === 34) {
        result += text.substring(start, pos);
        pos++;
        break;
      }
      if (ch === 92) {
        result += text.substring(start, pos);
        pos++;
        if (pos >= len) {
          scanError = 2;
          break;
        }
        const ch2 = text.charCodeAt(pos++);
        switch (ch2) {
          case 34:
            result += '"';
            break;
          case 92:
            result += "\\";
            break;
          case 47:
            result += "/";
            break;
          case 98:
            result += "\b";
            break;
          case 102:
            result += "\f";
            break;
          case 110:
            result += `
`;
            break;
          case 114:
            result += "\r";
            break;
          case 116:
            result += "\t";
            break;
          case 117:
            const ch3 = scanHexDigits(4, true);
            if (ch3 >= 0) {
              result += String.fromCharCode(ch3);
            } else {
              scanError = 4;
            }
            break;
          default:
            scanError = 5;
        }
        start = pos;
        continue;
      }
      if (ch >= 0 && ch <= 31) {
        if (isLineBreak(ch)) {
          result += text.substring(start, pos);
          scanError = 2;
          break;
        } else {
          scanError = 6;
        }
      }
      pos++;
    }
    return result;
  }
  function scanNext() {
    value = "";
    scanError = 0;
    tokenOffset = pos;
    lineStartOffset = lineNumber;
    prevTokenLineStartOffset = tokenLineStartOffset;
    if (pos >= len) {
      tokenOffset = len;
      return token = 17;
    }
    let code = text.charCodeAt(pos);
    if (isWhiteSpace(code)) {
      do {
        pos++;
        value += String.fromCharCode(code);
        code = text.charCodeAt(pos);
      } while (isWhiteSpace(code));
      return token = 15;
    }
    if (isLineBreak(code)) {
      pos++;
      value += String.fromCharCode(code);
      if (code === 13 && text.charCodeAt(pos) === 10) {
        pos++;
        value += `
`;
      }
      lineNumber++;
      tokenLineStartOffset = pos;
      return token = 14;
    }
    switch (code) {
      case 123:
        pos++;
        return token = 1;
      case 125:
        pos++;
        return token = 2;
      case 91:
        pos++;
        return token = 3;
      case 93:
        pos++;
        return token = 4;
      case 58:
        pos++;
        return token = 6;
      case 44:
        pos++;
        return token = 5;
      case 34:
        pos++;
        value = scanString();
        return token = 10;
      case 47:
        const start = pos - 1;
        if (text.charCodeAt(pos + 1) === 47) {
          pos += 2;
          while (pos < len) {
            if (isLineBreak(text.charCodeAt(pos))) {
              break;
            }
            pos++;
          }
          value = text.substring(start, pos);
          return token = 12;
        }
        if (text.charCodeAt(pos + 1) === 42) {
          pos += 2;
          const safeLength = len - 1;
          let commentClosed = false;
          while (pos < safeLength) {
            const ch = text.charCodeAt(pos);
            if (ch === 42 && text.charCodeAt(pos + 1) === 47) {
              pos += 2;
              commentClosed = true;
              break;
            }
            pos++;
            if (isLineBreak(ch)) {
              if (ch === 13 && text.charCodeAt(pos) === 10) {
                pos++;
              }
              lineNumber++;
              tokenLineStartOffset = pos;
            }
          }
          if (!commentClosed) {
            pos++;
            scanError = 1;
          }
          value = text.substring(start, pos);
          return token = 13;
        }
        value += String.fromCharCode(code);
        pos++;
        return token = 16;
      case 45:
        value += String.fromCharCode(code);
        pos++;
        if (pos === len || !isDigit(text.charCodeAt(pos))) {
          return token = 16;
        }
      case 48:
      case 49:
      case 50:
      case 51:
      case 52:
      case 53:
      case 54:
      case 55:
      case 56:
      case 57:
        value += scanNumber();
        return token = 11;
      default:
        while (pos < len && isUnknownContentCharacter(code)) {
          pos++;
          code = text.charCodeAt(pos);
        }
        if (tokenOffset !== pos) {
          value = text.substring(tokenOffset, pos);
          switch (value) {
            case "true":
              return token = 8;
            case "false":
              return token = 9;
            case "null":
              return token = 7;
          }
          return token = 16;
        }
        value += String.fromCharCode(code);
        pos++;
        return token = 16;
    }
  }
  function isUnknownContentCharacter(code) {
    if (isWhiteSpace(code) || isLineBreak(code)) {
      return false;
    }
    switch (code) {
      case 125:
      case 93:
      case 123:
      case 91:
      case 34:
      case 58:
      case 44:
      case 47:
        return false;
    }
    return true;
  }
  function scanNextNonTrivia() {
    let result;
    do {
      result = scanNext();
    } while (result >= 12 && result <= 15);
    return result;
  }
  return {
    setPosition,
    getPosition: () => pos,
    scan: ignoreTrivia ? scanNextNonTrivia : scanNext,
    getToken: () => token,
    getTokenValue: () => value,
    getTokenOffset: () => tokenOffset,
    getTokenLength: () => pos - tokenOffset,
    getTokenStartLine: () => lineStartOffset,
    getTokenStartCharacter: () => tokenOffset - prevTokenLineStartOffset,
    getTokenError: () => scanError
  };
}
function isWhiteSpace(ch) {
  return ch === 32 || ch === 9;
}
function isLineBreak(ch) {
  return ch === 10 || ch === 13;
}
function isDigit(ch) {
  return ch >= 48 && ch <= 57;
}
var CharacterCodes;
(function(CharacterCodes) {
  CharacterCodes[CharacterCodes["lineFeed"] = 10] = "lineFeed";
  CharacterCodes[CharacterCodes["carriageReturn"] = 13] = "carriageReturn";
  CharacterCodes[CharacterCodes["space"] = 32] = "space";
  CharacterCodes[CharacterCodes["_0"] = 48] = "_0";
  CharacterCodes[CharacterCodes["_1"] = 49] = "_1";
  CharacterCodes[CharacterCodes["_2"] = 50] = "_2";
  CharacterCodes[CharacterCodes["_3"] = 51] = "_3";
  CharacterCodes[CharacterCodes["_4"] = 52] = "_4";
  CharacterCodes[CharacterCodes["_5"] = 53] = "_5";
  CharacterCodes[CharacterCodes["_6"] = 54] = "_6";
  CharacterCodes[CharacterCodes["_7"] = 55] = "_7";
  CharacterCodes[CharacterCodes["_8"] = 56] = "_8";
  CharacterCodes[CharacterCodes["_9"] = 57] = "_9";
  CharacterCodes[CharacterCodes["a"] = 97] = "a";
  CharacterCodes[CharacterCodes["b"] = 98] = "b";
  CharacterCodes[CharacterCodes["c"] = 99] = "c";
  CharacterCodes[CharacterCodes["d"] = 100] = "d";
  CharacterCodes[CharacterCodes["e"] = 101] = "e";
  CharacterCodes[CharacterCodes["f"] = 102] = "f";
  CharacterCodes[CharacterCodes["g"] = 103] = "g";
  CharacterCodes[CharacterCodes["h"] = 104] = "h";
  CharacterCodes[CharacterCodes["i"] = 105] = "i";
  CharacterCodes[CharacterCodes["j"] = 106] = "j";
  CharacterCodes[CharacterCodes["k"] = 107] = "k";
  CharacterCodes[CharacterCodes["l"] = 108] = "l";
  CharacterCodes[CharacterCodes["m"] = 109] = "m";
  CharacterCodes[CharacterCodes["n"] = 110] = "n";
  CharacterCodes[CharacterCodes["o"] = 111] = "o";
  CharacterCodes[CharacterCodes["p"] = 112] = "p";
  CharacterCodes[CharacterCodes["q"] = 113] = "q";
  CharacterCodes[CharacterCodes["r"] = 114] = "r";
  CharacterCodes[CharacterCodes["s"] = 115] = "s";
  CharacterCodes[CharacterCodes["t"] = 116] = "t";
  CharacterCodes[CharacterCodes["u"] = 117] = "u";
  CharacterCodes[CharacterCodes["v"] = 118] = "v";
  CharacterCodes[CharacterCodes["w"] = 119] = "w";
  CharacterCodes[CharacterCodes["x"] = 120] = "x";
  CharacterCodes[CharacterCodes["y"] = 121] = "y";
  CharacterCodes[CharacterCodes["z"] = 122] = "z";
  CharacterCodes[CharacterCodes["A"] = 65] = "A";
  CharacterCodes[CharacterCodes["B"] = 66] = "B";
  CharacterCodes[CharacterCodes["C"] = 67] = "C";
  CharacterCodes[CharacterCodes["D"] = 68] = "D";
  CharacterCodes[CharacterCodes["E"] = 69] = "E";
  CharacterCodes[CharacterCodes["F"] = 70] = "F";
  CharacterCodes[CharacterCodes["G"] = 71] = "G";
  CharacterCodes[CharacterCodes["H"] = 72] = "H";
  CharacterCodes[CharacterCodes["I"] = 73] = "I";
  CharacterCodes[CharacterCodes["J"] = 74] = "J";
  CharacterCodes[CharacterCodes["K"] = 75] = "K";
  CharacterCodes[CharacterCodes["L"] = 76] = "L";
  CharacterCodes[CharacterCodes["M"] = 77] = "M";
  CharacterCodes[CharacterCodes["N"] = 78] = "N";
  CharacterCodes[CharacterCodes["O"] = 79] = "O";
  CharacterCodes[CharacterCodes["P"] = 80] = "P";
  CharacterCodes[CharacterCodes["Q"] = 81] = "Q";
  CharacterCodes[CharacterCodes["R"] = 82] = "R";
  CharacterCodes[CharacterCodes["S"] = 83] = "S";
  CharacterCodes[CharacterCodes["T"] = 84] = "T";
  CharacterCodes[CharacterCodes["U"] = 85] = "U";
  CharacterCodes[CharacterCodes["V"] = 86] = "V";
  CharacterCodes[CharacterCodes["W"] = 87] = "W";
  CharacterCodes[CharacterCodes["X"] = 88] = "X";
  CharacterCodes[CharacterCodes["Y"] = 89] = "Y";
  CharacterCodes[CharacterCodes["Z"] = 90] = "Z";
  CharacterCodes[CharacterCodes["asterisk"] = 42] = "asterisk";
  CharacterCodes[CharacterCodes["backslash"] = 92] = "backslash";
  CharacterCodes[CharacterCodes["closeBrace"] = 125] = "closeBrace";
  CharacterCodes[CharacterCodes["closeBracket"] = 93] = "closeBracket";
  CharacterCodes[CharacterCodes["colon"] = 58] = "colon";
  CharacterCodes[CharacterCodes["comma"] = 44] = "comma";
  CharacterCodes[CharacterCodes["dot"] = 46] = "dot";
  CharacterCodes[CharacterCodes["doubleQuote"] = 34] = "doubleQuote";
  CharacterCodes[CharacterCodes["minus"] = 45] = "minus";
  CharacterCodes[CharacterCodes["openBrace"] = 123] = "openBrace";
  CharacterCodes[CharacterCodes["openBracket"] = 91] = "openBracket";
  CharacterCodes[CharacterCodes["plus"] = 43] = "plus";
  CharacterCodes[CharacterCodes["slash"] = 47] = "slash";
  CharacterCodes[CharacterCodes["formFeed"] = 12] = "formFeed";
  CharacterCodes[CharacterCodes["tab"] = 9] = "tab";
})(CharacterCodes || (CharacterCodes = {}));

// node_modules/jsonc-parser/lib/esm/impl/string-intern.js
var cachedSpaces = new Array(20).fill(0).map((_, index) => {
  return " ".repeat(index);
});
var maxCachedValues = 200;
var cachedBreakLinesWithSpaces = {
  " ": {
    "\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return `
` + " ".repeat(index);
    }),
    "\r": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r" + " ".repeat(index);
    }),
    "\r\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return `\r
` + " ".repeat(index);
    })
  },
  "\t": {
    "\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return `
` + "\t".repeat(index);
    }),
    "\r": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r" + "\t".repeat(index);
    }),
    "\r\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return `\r
` + "\t".repeat(index);
    })
  }
};
var supportedEols = [`
`, "\r", `\r
`];

// node_modules/jsonc-parser/lib/esm/impl/format.js
function format(documentText, range, options) {
  let initialIndentLevel;
  let formatText;
  let formatTextStart;
  let rangeStart;
  let rangeEnd;
  if (range) {
    rangeStart = range.offset;
    rangeEnd = rangeStart + range.length;
    formatTextStart = rangeStart;
    while (formatTextStart > 0 && !isEOL(documentText, formatTextStart - 1)) {
      formatTextStart--;
    }
    let endOffset = rangeEnd;
    while (endOffset < documentText.length && !isEOL(documentText, endOffset)) {
      endOffset++;
    }
    formatText = documentText.substring(formatTextStart, endOffset);
    initialIndentLevel = computeIndentLevel(formatText, options);
  } else {
    formatText = documentText;
    initialIndentLevel = 0;
    formatTextStart = 0;
    rangeStart = 0;
    rangeEnd = documentText.length;
  }
  const eol = getEOL(options, documentText);
  const eolFastPathSupported = supportedEols.includes(eol);
  let numberLineBreaks = 0;
  let indentLevel = 0;
  let indentValue;
  if (options.insertSpaces) {
    indentValue = cachedSpaces[options.tabSize || 4] ?? repeat(cachedSpaces[1], options.tabSize || 4);
  } else {
    indentValue = "\t";
  }
  const indentType = indentValue === "\t" ? "\t" : " ";
  let scanner = createScanner(formatText, false);
  let hasError = false;
  function newLinesAndIndent() {
    if (numberLineBreaks > 1) {
      return repeat(eol, numberLineBreaks) + repeat(indentValue, initialIndentLevel + indentLevel);
    }
    const amountOfSpaces = indentValue.length * (initialIndentLevel + indentLevel);
    if (!eolFastPathSupported || amountOfSpaces > cachedBreakLinesWithSpaces[indentType][eol].length) {
      return eol + repeat(indentValue, initialIndentLevel + indentLevel);
    }
    if (amountOfSpaces <= 0) {
      return eol;
    }
    return cachedBreakLinesWithSpaces[indentType][eol][amountOfSpaces];
  }
  function scanNext() {
    let token = scanner.scan();
    numberLineBreaks = 0;
    while (token === 15 || token === 14) {
      if (token === 14 && options.keepLines) {
        numberLineBreaks += 1;
      } else if (token === 14) {
        numberLineBreaks = 1;
      }
      token = scanner.scan();
    }
    hasError = token === 16 || scanner.getTokenError() !== 0;
    return token;
  }
  const editOperations = [];
  function addEdit(text, startOffset, endOffset) {
    if (!hasError && (!range || startOffset < rangeEnd && endOffset > rangeStart) && documentText.substring(startOffset, endOffset) !== text) {
      editOperations.push({ offset: startOffset, length: endOffset - startOffset, content: text });
    }
  }
  let firstToken = scanNext();
  if (options.keepLines && numberLineBreaks > 0) {
    addEdit(repeat(eol, numberLineBreaks), 0, 0);
  }
  if (firstToken !== 17) {
    let firstTokenStart = scanner.getTokenOffset() + formatTextStart;
    let initialIndent = indentValue.length * initialIndentLevel < 20 && options.insertSpaces ? cachedSpaces[indentValue.length * initialIndentLevel] : repeat(indentValue, initialIndentLevel);
    addEdit(initialIndent, formatTextStart, firstTokenStart);
  }
  while (firstToken !== 17) {
    let firstTokenEnd = scanner.getTokenOffset() + scanner.getTokenLength() + formatTextStart;
    let secondToken = scanNext();
    let replaceContent = "";
    let needsLineBreak = false;
    while (numberLineBreaks === 0 && (secondToken === 12 || secondToken === 13)) {
      let commentTokenStart = scanner.getTokenOffset() + formatTextStart;
      addEdit(cachedSpaces[1], firstTokenEnd, commentTokenStart);
      firstTokenEnd = scanner.getTokenOffset() + scanner.getTokenLength() + formatTextStart;
      needsLineBreak = secondToken === 12;
      replaceContent = needsLineBreak ? newLinesAndIndent() : "";
      secondToken = scanNext();
    }
    if (secondToken === 2) {
      if (firstToken !== 1) {
        indentLevel--;
      }
      if (options.keepLines && numberLineBreaks > 0 || !options.keepLines && firstToken !== 1) {
        replaceContent = newLinesAndIndent();
      } else if (options.keepLines) {
        replaceContent = cachedSpaces[1];
      }
    } else if (secondToken === 4) {
      if (firstToken !== 3) {
        indentLevel--;
      }
      if (options.keepLines && numberLineBreaks > 0 || !options.keepLines && firstToken !== 3) {
        replaceContent = newLinesAndIndent();
      } else if (options.keepLines) {
        replaceContent = cachedSpaces[1];
      }
    } else {
      switch (firstToken) {
        case 3:
        case 1:
          indentLevel++;
          if (options.keepLines && numberLineBreaks > 0 || !options.keepLines) {
            replaceContent = newLinesAndIndent();
          } else {
            replaceContent = cachedSpaces[1];
          }
          break;
        case 5:
          if (options.keepLines && numberLineBreaks > 0 || !options.keepLines) {
            replaceContent = newLinesAndIndent();
          } else {
            replaceContent = cachedSpaces[1];
          }
          break;
        case 12:
          replaceContent = newLinesAndIndent();
          break;
        case 13:
          if (numberLineBreaks > 0) {
            replaceContent = newLinesAndIndent();
          } else if (!needsLineBreak) {
            replaceContent = cachedSpaces[1];
          }
          break;
        case 6:
          if (options.keepLines && numberLineBreaks > 0) {
            replaceContent = newLinesAndIndent();
          } else if (!needsLineBreak) {
            replaceContent = cachedSpaces[1];
          }
          break;
        case 10:
          if (options.keepLines && numberLineBreaks > 0) {
            replaceContent = newLinesAndIndent();
          } else if (secondToken === 6 && !needsLineBreak) {
            replaceContent = "";
          }
          break;
        case 7:
        case 8:
        case 9:
        case 11:
        case 2:
        case 4:
          if (options.keepLines && numberLineBreaks > 0) {
            replaceContent = newLinesAndIndent();
          } else {
            if ((secondToken === 12 || secondToken === 13) && !needsLineBreak) {
              replaceContent = cachedSpaces[1];
            } else if (secondToken !== 5 && secondToken !== 17) {
              hasError = true;
            }
          }
          break;
        case 16:
          hasError = true;
          break;
      }
      if (numberLineBreaks > 0 && (secondToken === 12 || secondToken === 13)) {
        replaceContent = newLinesAndIndent();
      }
    }
    if (secondToken === 17) {
      if (options.keepLines && numberLineBreaks > 0) {
        replaceContent = newLinesAndIndent();
      } else {
        replaceContent = options.insertFinalNewline ? eol : "";
      }
    }
    const secondTokenStart = scanner.getTokenOffset() + formatTextStart;
    addEdit(replaceContent, firstTokenEnd, secondTokenStart);
    firstToken = secondToken;
  }
  return editOperations;
}
function repeat(s, count) {
  let result = "";
  for (let i = 0;i < count; i++) {
    result += s;
  }
  return result;
}
function computeIndentLevel(content, options) {
  let i = 0;
  let nChars = 0;
  const tabSize = options.tabSize || 4;
  while (i < content.length) {
    let ch = content.charAt(i);
    if (ch === cachedSpaces[1]) {
      nChars++;
    } else if (ch === "\t") {
      nChars += tabSize;
    } else {
      break;
    }
    i++;
  }
  return Math.floor(nChars / tabSize);
}
function getEOL(options, text) {
  for (let i = 0;i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === "\r") {
      if (i + 1 < text.length && text.charAt(i + 1) === `
`) {
        return `\r
`;
      }
      return "\r";
    } else if (ch === `
`) {
      return `
`;
    }
  }
  return options && options.eol || `
`;
}
function isEOL(text, offset) {
  return `\r
`.indexOf(text.charAt(offset)) !== -1;
}

// node_modules/jsonc-parser/lib/esm/impl/parser.js
var ParseOptions;
(function(ParseOptions) {
  ParseOptions.DEFAULT = {
    allowTrailingComma: false
  };
})(ParseOptions || (ParseOptions = {}));
function parse(text, errors = [], options = ParseOptions.DEFAULT) {
  let currentProperty = null;
  let currentParent = [];
  const previousParents = [];
  function onValue(value) {
    if (Array.isArray(currentParent)) {
      currentParent.push(value);
    } else if (currentProperty !== null) {
      currentParent[currentProperty] = value;
    }
  }
  const visitor = {
    onObjectBegin: () => {
      const object = {};
      onValue(object);
      previousParents.push(currentParent);
      currentParent = object;
      currentProperty = null;
    },
    onObjectProperty: (name) => {
      currentProperty = name;
    },
    onObjectEnd: () => {
      currentParent = previousParents.pop();
    },
    onArrayBegin: () => {
      const array = [];
      onValue(array);
      previousParents.push(currentParent);
      currentParent = array;
      currentProperty = null;
    },
    onArrayEnd: () => {
      currentParent = previousParents.pop();
    },
    onLiteralValue: onValue,
    onError: (error, offset, length) => {
      errors.push({ error, offset, length });
    }
  };
  visit(text, visitor, options);
  return currentParent[0];
}
function parseTree(text, errors = [], options = ParseOptions.DEFAULT) {
  let currentParent = { type: "array", offset: -1, length: -1, children: [], parent: undefined };
  function ensurePropertyComplete(endOffset) {
    if (currentParent.type === "property") {
      currentParent.length = endOffset - currentParent.offset;
      currentParent = currentParent.parent;
    }
  }
  function onValue(valueNode) {
    currentParent.children.push(valueNode);
    return valueNode;
  }
  const visitor = {
    onObjectBegin: (offset) => {
      currentParent = onValue({ type: "object", offset, length: -1, parent: currentParent, children: [] });
    },
    onObjectProperty: (name, offset, length) => {
      currentParent = onValue({ type: "property", offset, length: -1, parent: currentParent, children: [] });
      currentParent.children.push({ type: "string", value: name, offset, length, parent: currentParent });
    },
    onObjectEnd: (offset, length) => {
      ensurePropertyComplete(offset + length);
      currentParent.length = offset + length - currentParent.offset;
      currentParent = currentParent.parent;
      ensurePropertyComplete(offset + length);
    },
    onArrayBegin: (offset, length) => {
      currentParent = onValue({ type: "array", offset, length: -1, parent: currentParent, children: [] });
    },
    onArrayEnd: (offset, length) => {
      currentParent.length = offset + length - currentParent.offset;
      currentParent = currentParent.parent;
      ensurePropertyComplete(offset + length);
    },
    onLiteralValue: (value, offset, length) => {
      onValue({ type: getNodeType(value), offset, length, parent: currentParent, value });
      ensurePropertyComplete(offset + length);
    },
    onSeparator: (sep, offset, length) => {
      if (currentParent.type === "property") {
        if (sep === ":") {
          currentParent.colonOffset = offset;
        } else if (sep === ",") {
          ensurePropertyComplete(offset);
        }
      }
    },
    onError: (error, offset, length) => {
      errors.push({ error, offset, length });
    }
  };
  visit(text, visitor, options);
  const result = currentParent.children[0];
  if (result) {
    delete result.parent;
  }
  return result;
}
function findNodeAtLocation(root, path) {
  if (!root) {
    return;
  }
  let node = root;
  for (let segment of path) {
    if (typeof segment === "string") {
      if (node.type !== "object" || !Array.isArray(node.children)) {
        return;
      }
      let found = false;
      for (const propertyNode of node.children) {
        if (Array.isArray(propertyNode.children) && propertyNode.children[0].value === segment && propertyNode.children.length === 2) {
          node = propertyNode.children[1];
          found = true;
          break;
        }
      }
      if (!found) {
        return;
      }
    } else {
      const index = segment;
      if (node.type !== "array" || index < 0 || !Array.isArray(node.children) || index >= node.children.length) {
        return;
      }
      node = node.children[index];
    }
  }
  return node;
}
function visit(text, visitor, options = ParseOptions.DEFAULT) {
  const _scanner = createScanner(text, false);
  const _jsonPath = [];
  let suppressedCallbacks = 0;
  function toNoArgVisit(visitFunction) {
    return visitFunction ? () => suppressedCallbacks === 0 && visitFunction(_scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter()) : () => true;
  }
  function toOneArgVisit(visitFunction) {
    return visitFunction ? (arg) => suppressedCallbacks === 0 && visitFunction(arg, _scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter()) : () => true;
  }
  function toOneArgVisitWithPath(visitFunction) {
    return visitFunction ? (arg) => suppressedCallbacks === 0 && visitFunction(arg, _scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter(), () => _jsonPath.slice()) : () => true;
  }
  function toBeginVisit(visitFunction) {
    return visitFunction ? () => {
      if (suppressedCallbacks > 0) {
        suppressedCallbacks++;
      } else {
        let cbReturn = visitFunction(_scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter(), () => _jsonPath.slice());
        if (cbReturn === false) {
          suppressedCallbacks = 1;
        }
      }
    } : () => true;
  }
  function toEndVisit(visitFunction) {
    return visitFunction ? () => {
      if (suppressedCallbacks > 0) {
        suppressedCallbacks--;
      }
      if (suppressedCallbacks === 0) {
        visitFunction(_scanner.getTokenOffset(), _scanner.getTokenLength(), _scanner.getTokenStartLine(), _scanner.getTokenStartCharacter());
      }
    } : () => true;
  }
  const onObjectBegin = toBeginVisit(visitor.onObjectBegin), onObjectProperty = toOneArgVisitWithPath(visitor.onObjectProperty), onObjectEnd = toEndVisit(visitor.onObjectEnd), onArrayBegin = toBeginVisit(visitor.onArrayBegin), onArrayEnd = toEndVisit(visitor.onArrayEnd), onLiteralValue = toOneArgVisitWithPath(visitor.onLiteralValue), onSeparator = toOneArgVisit(visitor.onSeparator), onComment = toNoArgVisit(visitor.onComment), onError = toOneArgVisit(visitor.onError);
  const disallowComments = options && options.disallowComments;
  const allowTrailingComma = options && options.allowTrailingComma;
  function scanNext() {
    while (true) {
      const token = _scanner.scan();
      switch (_scanner.getTokenError()) {
        case 4:
          handleError(14);
          break;
        case 5:
          handleError(15);
          break;
        case 3:
          handleError(13);
          break;
        case 1:
          if (!disallowComments) {
            handleError(11);
          }
          break;
        case 2:
          handleError(12);
          break;
        case 6:
          handleError(16);
          break;
      }
      switch (token) {
        case 12:
        case 13:
          if (disallowComments) {
            handleError(10);
          } else {
            onComment();
          }
          break;
        case 16:
          handleError(1);
          break;
        case 15:
        case 14:
          break;
        default:
          return token;
      }
    }
  }
  function handleError(error, skipUntilAfter = [], skipUntil = []) {
    onError(error);
    if (skipUntilAfter.length + skipUntil.length > 0) {
      let token = _scanner.getToken();
      while (token !== 17) {
        if (skipUntilAfter.indexOf(token) !== -1) {
          scanNext();
          break;
        } else if (skipUntil.indexOf(token) !== -1) {
          break;
        }
        token = scanNext();
      }
    }
  }
  function parseString(isValue) {
    const value = _scanner.getTokenValue();
    if (isValue) {
      onLiteralValue(value);
    } else {
      onObjectProperty(value);
      _jsonPath.push(value);
    }
    scanNext();
    return true;
  }
  function parseLiteral() {
    switch (_scanner.getToken()) {
      case 11:
        const tokenValue = _scanner.getTokenValue();
        let value = Number(tokenValue);
        if (isNaN(value)) {
          handleError(2);
          value = 0;
        }
        onLiteralValue(value);
        break;
      case 7:
        onLiteralValue(null);
        break;
      case 8:
        onLiteralValue(true);
        break;
      case 9:
        onLiteralValue(false);
        break;
      default:
        return false;
    }
    scanNext();
    return true;
  }
  function parseProperty() {
    if (_scanner.getToken() !== 10) {
      handleError(3, [], [2, 5]);
      return false;
    }
    parseString(false);
    if (_scanner.getToken() === 6) {
      onSeparator(":");
      scanNext();
      if (!parseValue()) {
        handleError(4, [], [2, 5]);
      }
    } else {
      handleError(5, [], [2, 5]);
    }
    _jsonPath.pop();
    return true;
  }
  function parseObject() {
    onObjectBegin();
    scanNext();
    let needsComma = false;
    while (_scanner.getToken() !== 2 && _scanner.getToken() !== 17) {
      if (_scanner.getToken() === 5) {
        if (!needsComma) {
          handleError(4, [], []);
        }
        onSeparator(",");
        scanNext();
        if (_scanner.getToken() === 2 && allowTrailingComma) {
          break;
        }
      } else if (needsComma) {
        handleError(6, [], []);
      }
      if (!parseProperty()) {
        handleError(4, [], [2, 5]);
      }
      needsComma = true;
    }
    onObjectEnd();
    if (_scanner.getToken() !== 2) {
      handleError(7, [2], []);
    } else {
      scanNext();
    }
    return true;
  }
  function parseArray() {
    onArrayBegin();
    scanNext();
    let isFirstElement = true;
    let needsComma = false;
    while (_scanner.getToken() !== 4 && _scanner.getToken() !== 17) {
      if (_scanner.getToken() === 5) {
        if (!needsComma) {
          handleError(4, [], []);
        }
        onSeparator(",");
        scanNext();
        if (_scanner.getToken() === 4 && allowTrailingComma) {
          break;
        }
      } else if (needsComma) {
        handleError(6, [], []);
      }
      if (isFirstElement) {
        _jsonPath.push(0);
        isFirstElement = false;
      } else {
        _jsonPath[_jsonPath.length - 1]++;
      }
      if (!parseValue()) {
        handleError(4, [], [4, 5]);
      }
      needsComma = true;
    }
    onArrayEnd();
    if (!isFirstElement) {
      _jsonPath.pop();
    }
    if (_scanner.getToken() !== 4) {
      handleError(8, [4], []);
    } else {
      scanNext();
    }
    return true;
  }
  function parseValue() {
    switch (_scanner.getToken()) {
      case 3:
        return parseArray();
      case 1:
        return parseObject();
      case 10:
        return parseString(true);
      default:
        return parseLiteral();
    }
  }
  scanNext();
  if (_scanner.getToken() === 17) {
    if (options.allowEmptyContent) {
      return true;
    }
    handleError(4, [], []);
    return false;
  }
  if (!parseValue()) {
    handleError(4, [], []);
    return false;
  }
  if (_scanner.getToken() !== 17) {
    handleError(9, [], []);
  }
  return true;
}
function getNodeType(value) {
  switch (typeof value) {
    case "boolean":
      return "boolean";
    case "number":
      return "number";
    case "string":
      return "string";
    case "object": {
      if (!value) {
        return "null";
      } else if (Array.isArray(value)) {
        return "array";
      }
      return "object";
    }
    default:
      return "null";
  }
}

// node_modules/jsonc-parser/lib/esm/impl/edit.js
function setProperty(text, originalPath, value, options) {
  const path = originalPath.slice();
  const errors = [];
  const root = parseTree(text, errors);
  let parent = undefined;
  let lastSegment = undefined;
  while (path.length > 0) {
    lastSegment = path.pop();
    parent = findNodeAtLocation(root, path);
    if (parent === undefined && value !== undefined) {
      if (typeof lastSegment === "string") {
        value = { [lastSegment]: value };
      } else {
        value = [value];
      }
    } else {
      break;
    }
  }
  if (!parent) {
    if (value === undefined) {
      throw new Error("Can not delete in empty document");
    }
    return withFormatting(text, { offset: root ? root.offset : 0, length: root ? root.length : 0, content: JSON.stringify(value) }, options);
  } else if (parent.type === "object" && typeof lastSegment === "string" && Array.isArray(parent.children)) {
    const existing = findNodeAtLocation(parent, [lastSegment]);
    if (existing !== undefined) {
      if (value === undefined) {
        if (!existing.parent) {
          throw new Error("Malformed AST");
        }
        const propertyIndex = parent.children.indexOf(existing.parent);
        let removeBegin;
        let removeEnd = existing.parent.offset + existing.parent.length;
        if (propertyIndex > 0) {
          let previous = parent.children[propertyIndex - 1];
          removeBegin = previous.offset + previous.length;
        } else {
          removeBegin = parent.offset + 1;
          if (parent.children.length > 1) {
            let next = parent.children[1];
            removeEnd = next.offset;
          }
        }
        return withFormatting(text, { offset: removeBegin, length: removeEnd - removeBegin, content: "" }, options);
      } else {
        return withFormatting(text, { offset: existing.offset, length: existing.length, content: JSON.stringify(value) }, options);
      }
    } else {
      if (value === undefined) {
        return [];
      }
      const newProperty = `${JSON.stringify(lastSegment)}: ${JSON.stringify(value)}`;
      const index = options.getInsertionIndex ? options.getInsertionIndex(parent.children.map((p) => p.children[0].value)) : parent.children.length;
      let edit;
      if (index > 0) {
        let previous = parent.children[index - 1];
        edit = { offset: previous.offset + previous.length, length: 0, content: "," + newProperty };
      } else if (parent.children.length === 0) {
        edit = { offset: parent.offset + 1, length: 0, content: newProperty };
      } else {
        edit = { offset: parent.offset + 1, length: 0, content: newProperty + "," };
      }
      return withFormatting(text, edit, options);
    }
  } else if (parent.type === "array" && typeof lastSegment === "number" && Array.isArray(parent.children)) {
    const insertIndex = lastSegment;
    if (insertIndex === -1) {
      const newProperty = `${JSON.stringify(value)}`;
      let edit;
      if (parent.children.length === 0) {
        edit = { offset: parent.offset + 1, length: 0, content: newProperty };
      } else {
        const previous = parent.children[parent.children.length - 1];
        edit = { offset: previous.offset + previous.length, length: 0, content: "," + newProperty };
      }
      return withFormatting(text, edit, options);
    } else if (value === undefined && parent.children.length >= 0) {
      const removalIndex = lastSegment;
      const toRemove = parent.children[removalIndex];
      let edit;
      if (parent.children.length === 1) {
        edit = { offset: parent.offset + 1, length: parent.length - 2, content: "" };
      } else if (parent.children.length - 1 === removalIndex) {
        let previous = parent.children[removalIndex - 1];
        let offset = previous.offset + previous.length;
        let parentEndOffset = parent.offset + parent.length;
        edit = { offset, length: parentEndOffset - 2 - offset, content: "" };
      } else {
        edit = { offset: toRemove.offset, length: parent.children[removalIndex + 1].offset - toRemove.offset, content: "" };
      }
      return withFormatting(text, edit, options);
    } else if (value !== undefined) {
      let edit;
      const newProperty = `${JSON.stringify(value)}`;
      if (!options.isArrayInsertion && parent.children.length > lastSegment) {
        const toModify = parent.children[lastSegment];
        edit = { offset: toModify.offset, length: toModify.length, content: newProperty };
      } else if (parent.children.length === 0 || lastSegment === 0) {
        edit = { offset: parent.offset + 1, length: 0, content: parent.children.length === 0 ? newProperty : newProperty + "," };
      } else {
        const index = lastSegment > parent.children.length ? parent.children.length : lastSegment;
        const previous = parent.children[index - 1];
        edit = { offset: previous.offset + previous.length, length: 0, content: "," + newProperty };
      }
      return withFormatting(text, edit, options);
    } else {
      throw new Error(`Can not ${value === undefined ? "remove" : options.isArrayInsertion ? "insert" : "modify"} Array index ${insertIndex} as length is not sufficient`);
    }
  } else {
    throw new Error(`Can not add ${typeof lastSegment !== "number" ? "index" : "property"} to parent of type ${parent.type}`);
  }
}
function withFormatting(text, edit, options) {
  if (!options.formattingOptions) {
    return [edit];
  }
  let newText = applyEdit(text, edit);
  let begin = edit.offset;
  let end = edit.offset + edit.content.length;
  if (edit.length === 0 || edit.content.length === 0) {
    while (begin > 0 && !isEOL(newText, begin - 1)) {
      begin--;
    }
    while (end < newText.length && !isEOL(newText, end)) {
      end++;
    }
  }
  const edits = format(newText, { offset: begin, length: end - begin }, { ...options.formattingOptions, keepLines: false });
  for (let i = edits.length - 1;i >= 0; i--) {
    const edit = edits[i];
    newText = applyEdit(newText, edit);
    begin = Math.min(begin, edit.offset);
    end = Math.max(end, edit.offset + edit.length);
    end += edit.content.length - edit.length;
  }
  const editLength = text.length - (newText.length - end) - begin;
  return [{ offset: begin, length: editLength, content: newText.substring(begin, end) }];
}
function applyEdit(text, edit) {
  return text.substring(0, edit.offset) + edit.content + text.substring(edit.offset + edit.length);
}

// node_modules/jsonc-parser/lib/esm/main.js
var ScanError;
(function(ScanError) {
  ScanError[ScanError["None"] = 0] = "None";
  ScanError[ScanError["UnexpectedEndOfComment"] = 1] = "UnexpectedEndOfComment";
  ScanError[ScanError["UnexpectedEndOfString"] = 2] = "UnexpectedEndOfString";
  ScanError[ScanError["UnexpectedEndOfNumber"] = 3] = "UnexpectedEndOfNumber";
  ScanError[ScanError["InvalidUnicode"] = 4] = "InvalidUnicode";
  ScanError[ScanError["InvalidEscapeCharacter"] = 5] = "InvalidEscapeCharacter";
  ScanError[ScanError["InvalidCharacter"] = 6] = "InvalidCharacter";
})(ScanError || (ScanError = {}));
var SyntaxKind;
(function(SyntaxKind) {
  SyntaxKind[SyntaxKind["OpenBraceToken"] = 1] = "OpenBraceToken";
  SyntaxKind[SyntaxKind["CloseBraceToken"] = 2] = "CloseBraceToken";
  SyntaxKind[SyntaxKind["OpenBracketToken"] = 3] = "OpenBracketToken";
  SyntaxKind[SyntaxKind["CloseBracketToken"] = 4] = "CloseBracketToken";
  SyntaxKind[SyntaxKind["CommaToken"] = 5] = "CommaToken";
  SyntaxKind[SyntaxKind["ColonToken"] = 6] = "ColonToken";
  SyntaxKind[SyntaxKind["NullKeyword"] = 7] = "NullKeyword";
  SyntaxKind[SyntaxKind["TrueKeyword"] = 8] = "TrueKeyword";
  SyntaxKind[SyntaxKind["FalseKeyword"] = 9] = "FalseKeyword";
  SyntaxKind[SyntaxKind["StringLiteral"] = 10] = "StringLiteral";
  SyntaxKind[SyntaxKind["NumericLiteral"] = 11] = "NumericLiteral";
  SyntaxKind[SyntaxKind["LineCommentTrivia"] = 12] = "LineCommentTrivia";
  SyntaxKind[SyntaxKind["BlockCommentTrivia"] = 13] = "BlockCommentTrivia";
  SyntaxKind[SyntaxKind["LineBreakTrivia"] = 14] = "LineBreakTrivia";
  SyntaxKind[SyntaxKind["Trivia"] = 15] = "Trivia";
  SyntaxKind[SyntaxKind["Unknown"] = 16] = "Unknown";
  SyntaxKind[SyntaxKind["EOF"] = 17] = "EOF";
})(SyntaxKind || (SyntaxKind = {}));
var parse2 = parse;
var ParseErrorCode;
(function(ParseErrorCode) {
  ParseErrorCode[ParseErrorCode["InvalidSymbol"] = 1] = "InvalidSymbol";
  ParseErrorCode[ParseErrorCode["InvalidNumberFormat"] = 2] = "InvalidNumberFormat";
  ParseErrorCode[ParseErrorCode["PropertyNameExpected"] = 3] = "PropertyNameExpected";
  ParseErrorCode[ParseErrorCode["ValueExpected"] = 4] = "ValueExpected";
  ParseErrorCode[ParseErrorCode["ColonExpected"] = 5] = "ColonExpected";
  ParseErrorCode[ParseErrorCode["CommaExpected"] = 6] = "CommaExpected";
  ParseErrorCode[ParseErrorCode["CloseBraceExpected"] = 7] = "CloseBraceExpected";
  ParseErrorCode[ParseErrorCode["CloseBracketExpected"] = 8] = "CloseBracketExpected";
  ParseErrorCode[ParseErrorCode["EndOfFileExpected"] = 9] = "EndOfFileExpected";
  ParseErrorCode[ParseErrorCode["InvalidCommentToken"] = 10] = "InvalidCommentToken";
  ParseErrorCode[ParseErrorCode["UnexpectedEndOfComment"] = 11] = "UnexpectedEndOfComment";
  ParseErrorCode[ParseErrorCode["UnexpectedEndOfString"] = 12] = "UnexpectedEndOfString";
  ParseErrorCode[ParseErrorCode["UnexpectedEndOfNumber"] = 13] = "UnexpectedEndOfNumber";
  ParseErrorCode[ParseErrorCode["InvalidUnicode"] = 14] = "InvalidUnicode";
  ParseErrorCode[ParseErrorCode["InvalidEscapeCharacter"] = 15] = "InvalidEscapeCharacter";
  ParseErrorCode[ParseErrorCode["InvalidCharacter"] = 16] = "InvalidCharacter";
})(ParseErrorCode || (ParseErrorCode = {}));
function modify(text, path, value, options) {
  return setProperty(text, path, value, options);
}
function applyEdits(text, edits) {
  let sortedEdits = edits.slice(0).sort((a, b) => {
    const diff = a.offset - b.offset;
    if (diff === 0) {
      return a.length - b.length;
    }
    return diff;
  });
  let lastModifiedOffset = text.length;
  for (let i = sortedEdits.length - 1;i >= 0; i--) {
    let e = sortedEdits[i];
    if (e.offset + e.length <= lastModifiedOffset) {
      text = applyEdit(text, e);
    } else {
      throw new Error("Overlapping edit");
    }
    lastModifiedOffset = e.offset;
  }
  return text;
}

// service/mcp.ts
import { spawn } from "node:child_process";
var DEFAULT_TIMEOUT_MS = 45000;
var PROTOCOL_VERSION = "2025-06-18";
var resolveEnv = (value) => value.replace(/\{env:([^}]+)\}/g, (_match, name) => process.env[name.trim()] ?? "");
var resolveMap = (map) => {
  const out = {};
  for (const [key, value] of Object.entries(map ?? {})) {
    out[key] = resolveEnv(String(value));
  }
  return out;
};
var textOf = (value) => {
  if (value === undefined || value === null)
    return "";
  if (typeof value === "string")
    return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};
var contentText = (result) => {
  const value = result;
  const parts = value?.content;
  if (Array.isArray(parts)) {
    const lines = [];
    for (const part of parts) {
      const item = part;
      if (typeof item?.text === "string") {
        lines.push(item.text);
      } else if (item?.type === "image" || item?.type === "audio") {
        lines.push(`[${String(item.type)} ${String(item.mimeType ?? "binary")}]`);
      } else if (item?.data !== undefined) {
        lines.push(textOf(item));
      }
    }
    if (lines.length > 0)
      return lines.join(`
`);
  }
  if (value?.structuredContent !== undefined)
    return textOf(value.structuredContent);
  if (typeof parts === "string" && parts)
    return parts;
  if (value?.toolResult !== undefined)
    return textOf(value.toolResult);
  return textOf(result);
};
var withTimeout = async (work, ms) => {
  const controller = new AbortController;
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
};
var initializeParams = () => ({
  protocolVersion: PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: { name: "mcp-console", version: "0.4.0" }
});
var readSse = (text, id) => {
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join(`
`);
    if (!data)
      continue;
    try {
      const message = JSON.parse(data);
      if (message.id === id && (message.result !== undefined || message.error !== undefined)) {
        return message;
      }
    } catch {}
  }
  return null;
};
var remoteCall = async (config, tool, args, timeoutMs) => {
  const url = config.url?.trim();
  if (!url)
    throw new Error("This server has no URL.");
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...resolveMap(config.headers)
  };
  let sessionId = null;
  const post = async (payload) => {
    const response = await fetch(url, {
      method: "POST",
      headers: sessionId ? { ...headers, "mcp-session-id": sessionId } : headers,
      body: JSON.stringify(payload)
    });
    const text = await response.text();
    const session = response.headers.get("mcp-session-id");
    if (response.status === 401 || response.status === 403) {
      throw new Error(`The server refused the call (${response.status}). Sign in under Settings → MCP.`);
    }
    return { status: response.status, text, session };
  };
  const started = Date.now();
  return withTimeout(async () => {
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: initializeParams() });
    sessionId = init.session;
    const initMessage = init.text.trim().startsWith("event:") || init.text.includes("data:") ? readSse(init.text, 1) : safeParse(init.text);
    if (initMessage?.error) {
      throw new Error(initMessage.error.message ?? "The server refused to start a session.");
    }
    if (init.status >= 400) {
      throw new Error(`The server answered ${init.status} to initialize.`);
    }
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => {
      return;
    });
    const answer = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } });
    const message = answer.text.trim().startsWith("event:") || answer.text.includes("data:") ? readSse(answer.text, 2) : safeParse(answer.text);
    if (!message) {
      throw new Error(answer.status >= 400 ? `The server answered ${answer.status}.` : "The server sent no answer.");
    }
    if (message.error)
      throw new Error(message.error.message ?? "The tool failed.");
    const result = message.result;
    const text = contentText(result);
    return {
      ok: true,
      text,
      isError: result?.isError === true || /\b(isError"?\s*:\s*true)\b/.test(text.slice(0, 200)),
      durationMs: Date.now() - started
    };
  }, timeoutMs).catch((error) => {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`The server did not answer in ${Math.round(timeoutMs / 1000)}s.`);
    }
    throw error;
  });
};
var safeParse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
var quote = (value) => /^[\w@%+=:,./\\-]+$/.test(value) ? value : `"${value.replace(/"/g, "\\\"")}"`;
var localCall = async (config, tool, args, timeoutMs) => {
  const command = (config.command ?? []).filter((part) => part.length > 0);
  if (command.length === 0)
    throw new Error("This server has no command.");
  const env = { ...process.env, ...resolveMap(config.environment) };
  const started = Date.now();
  const win = process.platform === "win32";
  const program = command[0] ?? "";
  const line = command.map(quote).join(" ");
  const child = win ? spawn(line, { shell: true, windowsHide: true, env, cwd: config.cwd }) : spawn(program, command.slice(1), { windowsHide: true, env, cwd: config.cwd });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk.toString("utf8")}`.slice(-2000);
  });
  const pending = new Map;
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf(`
`);
    while (index >= 0) {
      const lineText = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf(`
`);
      if (!lineText)
        continue;
      const message = safeParse(lineText);
      if (!message)
        continue;
      const waiter = typeof message.id === "number" ? pending.get(message.id) : undefined;
      if (waiter) {
        pending.delete(message.id);
        waiter(message);
      }
    }
  });
  const exited = new Promise((_resolve, reject) => {
    child.on("error", (error) => reject(new Error(`Could not start ${command[0]}: ${error.message}`)));
    child.on("exit", (code) => {
      const tail = stderr.trim();
      reject(new Error(`${command[0]} exited with code ${code ?? "unknown"}${tail ? `: ${tail.slice(-300)}` : ""}`));
    });
  });
  const send = (message, id) => new Promise((resolve, reject) => {
    if (id !== undefined)
      pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify(message)}
`, (error) => {
      if (error)
        reject(new Error(`Could not talk to ${command[0]}: ${error.message}`));
    });
    if (id === undefined)
      resolve(null);
  });
  const fail = (message) => {
    throw new Error(message);
  };
  try {
    const result = await Promise.race([
      (async () => {
        const init = await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: initializeParams() }, 1);
        if (init?.error)
          fail(init.error.message ?? "The server refused to start a session.");
        await send({ jsonrpc: "2.0", method: "notifications/initialized" });
        const answer = await send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } }, 2);
        if (!answer) {
          fail("The server sent no answer.");
        }
        if (answer?.error)
          fail(answer.error.message ?? "The tool failed.");
        const payload = answer?.result;
        return {
          ok: true,
          text: contentText(payload),
          isError: payload?.isError === true,
          durationMs: Date.now() - started
        };
      })(),
      exited,
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error(`The server did not answer in ${Math.round(timeoutMs / 1000)}s.`)), timeoutMs);
      })
    ]);
    return result;
  } finally {
    pending.clear();
    child.stdin.end();
    child.kill();
  }
};
var callMcpTool = async (config, tool, args, timeoutMs = DEFAULT_TIMEOUT_MS) => config.type === "remote" ? remoteCall(config, tool, args, timeoutMs) : localCall(config, tool, args, timeoutMs);
var RUNTIME_TIMEOUT_MS = 180000;
var callToolThroughRuntime = async (runner, server, tool, args, sessionID) => {
  const controller = new AbortController;
  const timer = setTimeout(() => controller.abort(), RUNTIME_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${runner.port}/call`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${runner.token}`
      },
      body: JSON.stringify({ server, tool, arguments: args, sessionID }),
      signal: controller.signal
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failure = new Error(controller.signal.aborted ? `The OpenCode runtime did not answer in ${Math.round(RUNTIME_TIMEOUT_MS / 1000)}s.` : `Could not reach the OpenCode runtime: ${message}`);
    failure.unreachable = true;
    throw failure;
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  const answer = safeParse(text);
  if (!response.ok) {
    const failure = new Error(typeof answer?.message === "string" ? answer.message : `The OpenCode runtime answered ${response.status}.`);
    failure.unreachable = response.status === 404 || response.status === 401 || response.status === 409;
    failure.notSession = response.status === 409;
    throw failure;
  }
  if (!answer || typeof answer !== "object")
    throw new Error("The OpenCode runtime sent no answer.");
  const durationMs = typeof answer.durationMs === "number" ? answer.durationMs : 0;
  if (answer.ok !== true) {
    return {
      ok: false,
      text: "",
      isError: true,
      durationMs,
      message: typeof answer.message === "string" ? answer.message : "The tool failed."
    };
  }
  return {
    ok: true,
    text: typeof answer.text === "string" ? answer.text : "",
    isError: answer.isError === true,
    durationMs
  };
};

// service/main.ts
var PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT ?? 0);
var TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
var HOME = os.homedir();
var ROOT = path.join(HOME, ".openmcp-console");
var INSTANCES = path.join(ROOT, "instances");
var FAVORITES_FILE = path.join(ROOT, "favorites.json");
var MANUAL_FILE = path.join(ROOT, "manual-calls.json");
var MANUAL_MAX = 200;
var pendingFocus = null;
var hash = (text) => createHash("sha1").update(text).digest("hex").slice(0, 16);
var sameDir = (left, right) => {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
};
var readJson = async (file) => {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return null;
  }
};
var writeAtomic = async (file, text) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  await fs.writeFile(temp, text, "utf8");
  await fs.rename(temp, file);
};
var uniqueDirs = (snapshots) => {
  const seen = new Set;
  const out = [];
  for (const snapshot of [...snapshots].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))) {
    const key = process.platform === "win32" ? path.resolve(snapshot.directory).toLowerCase() : path.resolve(snapshot.directory);
    if (seen.has(key))
      continue;
    seen.add(key);
    out.push(snapshot);
  }
  return out;
};
var withSessionId = (call) => ({
  ...call,
  sessionID: call.sessionID || call.sessionId || ""
});
var loadSnapshots = async () => {
  let names = [];
  try {
    names = await fs.readdir(INSTANCES);
  } catch {
    return [];
  }
  const snapshots = [];
  for (const name of names) {
    if (!name.endsWith(".json"))
      continue;
    const snapshot = await readJson(path.join(INSTANCES, name));
    if (snapshot?.v === 1 && typeof snapshot.directory === "string" && Array.isArray(snapshot.calls)) {
      snapshots.push({ ...snapshot, calls: snapshot.calls.map(withSessionId) });
    }
  }
  return snapshots;
};
var isLive = (snapshot) => !snapshot.stoppedAt && Date.now() - (snapshot.updatedAt ?? 0) < 3 * 60 * 1000;
var LAUNCH_FAILURE = /already running|failed to launch|failed to start|not connected|connection closed|did not connect|server disconnected|econnrefused|enoent|spawn/i;
var lastSuccess = (snapshot, server) => {
  let latest = 0;
  for (const call of snapshot.calls ?? []) {
    if (call.server !== server || call.status !== "completed")
      continue;
    latest = Math.max(latest, call.endedAt ?? call.startedAt ?? 0);
  }
  return latest;
};
var runnersFor = async (directory, server, tool) => {
  const snapshots = newestFirst((await loadSnapshots()).filter(isLive));
  const candidates = snapshots.filter((snapshot) => (snapshot.tools ?? []).some((item) => item.server === server && item.name === tool)).filter((snapshot) => snapshot.runner && typeof snapshot.runner.port === "number" && typeof snapshot.runner.token === "string" && snapshot.runner.token).map((snapshot) => ({
    runner: { port: snapshot.runner.port, token: snapshot.runner.token },
    success: lastSuccess(snapshot, server),
    scoped: directory ? sameDir(snapshot.directory, directory) : false,
    updatedAt: snapshot.updatedAt ?? 0
  })).sort((left, right) => right.success - left.success || Number(right.scoped) - Number(left.scoped) || right.updatedAt - left.updatedAt);
  const runners = [];
  const seen = new Set;
  for (const candidate of candidates) {
    const key = `${candidate.runner.port}:${candidate.runner.token}`;
    if (seen.has(key))
      continue;
    seen.add(key);
    runners.push(candidate.runner);
  }
  return runners;
};
var readFavorites = async () => {
  const value = await readJson(FAVORITES_FILE);
  const clean = (list) => Array.isArray(list) ? [...new Set(list.filter((item) => typeof item === "string" && item.length > 0))] : [];
  return { servers: clean(value?.servers), tools: clean(value?.tools) };
};
var writeFavorites = async (favorites) => {
  await writeAtomic(FAVORITES_FILE, `${JSON.stringify(favorites, null, 2)}
`);
};
var readManualCalls = async () => {
  const value = await readJson(MANUAL_FILE);
  if (!Array.isArray(value))
    return [];
  return value.filter((call) => Boolean(call) && typeof call.id === "string" && typeof call.server === "string" && typeof call.tool === "string");
};
var appendManualCall = async (call) => {
  const all = await readManualCalls();
  all.unshift(call);
  await writeAtomic(MANUAL_FILE, `${JSON.stringify(all.slice(0, MANUAL_MAX), null, 1)}
`).catch(() => {
    return;
  });
};
var configCandidates = (directory) => {
  const files = [];
  if (directory) {
    let current = path.resolve(directory);
    const seen = new Set;
    while (!seen.has(current)) {
      seen.add(current);
      files.push({ file: path.join(current, ".opencode", "opencode.jsonc"), scope: "project" }, { file: path.join(current, ".opencode", "opencode.json"), scope: "project" }, { file: path.join(current, "opencode.jsonc"), scope: "project" }, { file: path.join(current, "opencode.json"), scope: "project" });
      const parent = path.dirname(current);
      if (parent === current)
        break;
      current = parent;
    }
  }
  const configHome = process.env.XDG_CONFIG_HOME ? path.join(process.env.XDG_CONFIG_HOME, "opencode") : path.join(HOME, ".config", "opencode");
  files.push({ file: path.join(configHome, "opencode.jsonc"), scope: "global" }, { file: path.join(configHome, "opencode.json"), scope: "global" }, { file: path.join(HOME, ".opencode", "opencode.jsonc"), scope: "global" }, { file: path.join(HOME, ".opencode", "opencode.json"), scope: "global" });
  const seenFiles = new Set;
  return files.filter(({ file }) => {
    const key = process.platform === "win32" ? file.toLowerCase() : file;
    if (seenFiles.has(key))
      return false;
    seenFiles.add(key);
    return true;
  });
};
var serverNodes = (text, file, scope) => {
  const data = parse2(text, [], { allowTrailingComma: true, disallowComments: false });
  const mcp = data?.mcp;
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp))
    return [];
  const mcpObject = mcp;
  const hasServers = mcpObject.servers && typeof mcpObject.servers === "object" && !Array.isArray(mcpObject.servers);
  const basePath = hasServers ? ["mcp", "servers"] : ["mcp"];
  const servers = hasServers ? mcpObject.servers : mcpObject;
  const revision = hash(text);
  const nodes = [];
  for (const [name, raw] of Object.entries(servers)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      continue;
    const config = raw;
    const type = config.type === "remote" ? "remote" : config.type === "local" ? "local" : typeof config.url === "string" ? "remote" : typeof config.command !== "undefined" ? "local" : null;
    if (!type)
      continue;
    nodes.push({
      basePath,
      name,
      config,
      text,
      revision,
      entry: {
        name,
        file,
        scope,
        type,
        url: typeof config.url === "string" ? config.url : undefined,
        command: Array.isArray(config.command) ? config.command.map(String) : undefined,
        cwd: typeof config.cwd === "string" ? config.cwd : undefined,
        environment: config.environment && typeof config.environment === "object" ? config.environment : undefined,
        headers: config.headers && typeof config.headers === "object" ? config.headers : undefined,
        disabled: config.disabled === true,
        codemode: config.codemode !== false,
        authed: Boolean(config.oauth && config.oauth !== false),
        revision
      }
    });
  }
  return nodes;
};
var readConfigFiles = async (directory) => {
  const entries = [];
  const nodes = new Map;
  const files = [];
  const seen = new Set;
  for (const candidate of configCandidates(directory)) {
    const text = await fs.readFile(candidate.file, "utf8").catch(() => null);
    if (text === null)
      continue;
    files.push(candidate.file);
    for (const node of serverNodes(text, candidate.file, candidate.scope)) {
      if (seen.has(node.name))
        continue;
      seen.add(node.name);
      entries.push(node.entry);
      nodes.set(node.name, node);
    }
  }
  return { entries, nodes, files };
};
var mergeServer = (servers, server) => {
  if (!server?.name || servers.has(server.name))
    return;
  servers.set(server.name, server);
};
var mergeTool = (tools, tool) => {
  if (!tool?.id || tools.has(tool.id))
    return;
  tools.set(tool.id, tool);
};
var toInventoryServer = (server, directory, entry) => ({
  ...server,
  directory,
  type: entry?.type ?? server.type,
  url: entry?.url ?? server.url,
  command: entry?.command ?? server.command,
  disabled: entry?.disabled ?? server.disabled,
  codemode: entry?.codemode ?? server.codemode,
  toolCount: server.tools ?? 0
});
var mergeSnapshots = (snapshots) => {
  const servers = new Map;
  const tools = new Map;
  for (const snapshot of snapshots) {
    for (const server of snapshot.servers ?? [])
      mergeServer(servers, server);
    for (const tool of snapshot.tools ?? [])
      mergeTool(tools, tool);
  }
  return { servers: [...servers.values()], tools: [...tools.values()], snapshots };
};
var newestFirst = (snapshots) => [...snapshots].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
var inventoryAnswer = async (directory) => {
  const snapshots = newestFirst(await loadSnapshots());
  const scoped = directory ? snapshots.filter((snapshot) => sameDir(snapshot.directory, directory)) : snapshots;
  const merged = mergeSnapshots(scoped.length > 0 && scoped.some((snapshot) => (snapshot.servers ?? []).length > 0) ? [...scoped, ...snapshots] : snapshots);
  const config = directory ? await readConfigFiles(directory) : { entries: [], nodes: new Map, files: [] };
  const configByName = new Map(config.entries.map((entry) => [entry.name, entry]));
  const toolCounts = new Map;
  for (const tool of merged.tools)
    toolCounts.set(tool.server, (toolCounts.get(tool.server) ?? 0) + 1);
  const directories = uniqueDirs(snapshots).map((snapshot) => ({
    directory: snapshot.directory,
    name: snapshot.projectName ?? path.basename(snapshot.directory),
    updatedAt: snapshot.updatedAt,
    live: isLive(snapshot)
  }));
  const servers = merged.servers.map((server) => toInventoryServer({ ...server, tools: toolCounts.get(server.name) ?? server.tools ?? 0 }, directory ?? snapshots.find((snapshot) => (snapshot.servers ?? []).some((item) => item.name === server.name))?.directory ?? "", configByName.get(server.name)));
  for (const entry of config.entries) {
    if (servers.some((server) => server.name === entry.name))
      continue;
    servers.push(toInventoryServer({ name: entry.name, status: entry.disabled ? "disabled" : "unknown", tools: 0 }, directory ?? "", entry));
  }
  servers.sort((a, b) => Number(a.disabled === true) - Number(b.disabled === true) || a.name.localeCompare(b.name));
  return {
    directory,
    servers,
    tools: merged.tools,
    directories,
    instances: scoped.length > 0 ? scoped.length : snapshots.length,
    live: snapshots.some((snapshot) => isLive(snapshot)),
    dataDir: ROOT
  };
};
var usageAnswer = async (directory, sessionId) => {
  const snapshots = await loadSnapshots();
  const merged = mergeSnapshots(newestFirst(snapshots));
  const titles = new Map;
  const directoriesBySession = new Map;
  for (const snapshot of [...snapshots].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))) {
    for (const [id, session] of Object.entries(snapshot.sessions ?? {})) {
      if (session?.title)
        titles.set(id, session.title);
      directoriesBySession.set(id, snapshot.directory);
    }
    for (const call of snapshot.calls ?? []) {
      if (call.sessionTitle)
        titles.set(call.sessionID, call.sessionTitle);
      directoriesBySession.set(call.sessionID, snapshot.directory);
    }
  }
  const sessionsInDirectory = new Set;
  if (directory) {
    for (const snapshot of snapshots) {
      if (!sameDir(snapshot.directory, directory))
        continue;
      for (const id of Object.keys(snapshot.sessions ?? {}))
        sessionsInDirectory.add(id);
      for (const call of snapshot.calls ?? [])
        sessionsInDirectory.add(call.sessionID);
    }
  }
  const callsBySession = new Map;
  for (const snapshot of snapshots) {
    for (const call of snapshot.calls ?? []) {
      if (sessionId) {
        if (call.sessionID !== sessionId)
          continue;
      } else if (directory && !sessionsInDirectory.has(call.sessionID)) {
        continue;
      }
      const list = callsBySession.get(call.sessionID) ?? [];
      list.push({ ...call, sessionTitle: call.sessionTitle ?? titles.get(call.sessionID), directory: snapshot.directory });
      callsBySession.set(call.sessionID, list);
    }
  }
  const sessions = [];
  for (const [id, calls] of callsBySession) {
    const sorted = [...calls].sort((a, b) => b.startedAt - a.startedAt).slice(0, 300);
    const lastAt = sorted[0]?.startedAt ?? 0;
    const live = sorted.filter((call) => call.status === "running");
    sessions.push({
      sessionID: id,
      title: titles.get(id) ?? id,
      directory: directoriesBySession.get(id) ?? directory ?? "",
      calls: sorted,
      count: sorted.length,
      errorCount: sorted.filter((call) => call.status === "error").length,
      lastAt: live[0]?.startedAt ?? lastAt,
      totalMs: sorted.reduce((total, call) => total + (call.endedAt ? call.endedAt - call.startedAt : 0), 0)
    });
  }
  if (!sessionId) {
    const manual = (await readManualCalls()).filter((call) => !directory || sameDir(call.directory, directory));
    const byDirectory = new Map;
    for (const call of manual) {
      const id = `manual:${call.directory}`;
      const list = byDirectory.get(id) ?? [];
      list.push({ ...call, sessionTitle: call.sessionTitle ?? "Run from MCP Console" });
      byDirectory.set(id, list);
    }
    for (const [id, calls] of byDirectory) {
      const sorted = [...calls].sort((a, b) => b.startedAt - a.startedAt).slice(0, 300);
      const first = sorted[0];
      if (!first)
        continue;
      sessions.push({
        sessionID: id,
        title: "Run from MCP Console",
        directory: first.directory,
        calls: sorted,
        count: sorted.length,
        errorCount: sorted.filter((call) => call.status === "error").length,
        lastAt: first.startedAt,
        totalMs: sorted.reduce((total, call) => total + (call.endedAt ? call.endedAt - call.startedAt : 0), 0)
      });
    }
  }
  sessions.sort((a, b) => b.lastAt - a.lastAt);
  const allCalls = sessions.flatMap((session) => session.calls);
  return {
    directory,
    sessions,
    totals: {
      calls: allCalls.length,
      errors: allCalls.filter((call) => call.status === "error").length,
      sessions: sessions.length,
      servers: merged.servers.length,
      tools: merged.tools.length
    }
  };
};
var patchServer = async (directory, body) => {
  const server = typeof body.server === "string" ? body.server : "";
  const file = typeof body.file === "string" ? body.file : "";
  const revision = typeof body.revision === "string" ? body.revision : "";
  const patch = body.patch && typeof body.patch === "object" ? body.patch : {};
  if (!server || !file)
    return { error: "Missing server or file.", status: 400 };
  const candidate = configCandidates(directory).find((item) => sameDir(item.file, file));
  if (!candidate)
    return { error: "That file is not an OpenCode config for this project.", status: 400 };
  let text;
  try {
    text = await fs.readFile(candidate.file, "utf8");
  } catch {
    return { error: "The config file is no longer there.", status: 404 };
  }
  if (hash(text) !== revision)
    return { error: "The config file changed since it was read. Reopen the editor and try again.", status: 409 };
  const node = serverNodes(text, candidate.file, candidate.scope).find((item) => item.name === server);
  if (!node)
    return { error: "That server is no longer in the config file.", status: 404 };
  const eol = text.includes(`\r
`) ? `\r
` : `
`;
  const formattingOptions = { insertSpaces: true, tabSize: 2, eol };
  let next = text;
  const set = (key, value) => {
    const edits = modify(next, [...node.basePath, server, key], value, { formattingOptions });
    next = applyEdits(next, edits);
  };
  if (typeof patch.url === "string" && patch.url.trim())
    set("url", patch.url.trim());
  if (Array.isArray(patch.command)) {
    const command = patch.command.map((part) => String(part)).filter((part) => part.length > 0);
    if (command.length === 0)
      set("command", undefined);
    else
      set("command", command);
  }
  if (typeof patch.cwd === "string")
    set("cwd", patch.cwd.trim() || undefined);
  if (patch.environment !== undefined) {
    const entries = Object.entries(patch.environment).filter(([key, value]) => key.trim() && String(value).length > 0);
    set("environment", entries.length ? Object.fromEntries(entries) : undefined);
  }
  if (patch.headers !== undefined) {
    const entries = Object.entries(patch.headers).filter(([key, value]) => key.trim() && String(value).length > 0);
    set("headers", entries.length ? Object.fromEntries(entries) : undefined);
  }
  if (typeof patch.disabled === "boolean")
    set("disabled", patch.disabled);
  if (typeof patch.codemode === "boolean")
    set("codemode", patch.codemode);
  if (next === text)
    return { ok: true, file: candidate.file, revision };
  await fs.copyFile(candidate.file, `${candidate.file}.mcp-console.bak`).catch(() => {
    return;
  });
  await writeAtomic(candidate.file, next);
  return { ok: true, file: candidate.file, revision: hash(next) };
};
var routes = async (request, body) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const directory = url.searchParams.get("directory");
  const sessionId = url.searchParams.get("sessionId");
  const method = request.method ?? "GET";
  if (url.pathname === "/health")
    return { status: 200, body: { ok: true } };
  if (url.pathname === "/inventory" && method === "GET") {
    return { status: 200, body: await inventoryAnswer(directory) };
  }
  if (url.pathname === "/usage" && method === "GET") {
    return { status: 200, body: await usageAnswer(directory, sessionId) };
  }
  if (url.pathname === "/favorites" && method === "GET") {
    return { status: 200, body: await readFavorites() };
  }
  if (url.pathname === "/favorites" && method === "POST") {
    const parsed = JSON.parse(body || "{}");
    const key = typeof parsed.key === "string" ? parsed.key.trim() : "";
    if (!key || parsed.kind !== "server" && parsed.kind !== "tool") {
      return { status: 400, body: { message: "Send a server or tool key." } };
    }
    const favorites = await readFavorites();
    const list = parsed.kind === "server" ? favorites.servers : favorites.tools;
    const has = list.includes(key);
    if (parsed.value === false && has)
      list.splice(list.indexOf(key), 1);
    if (parsed.value !== false && !has)
      list.push(key);
    await writeFavorites(favorites);
    return { status: 200, body: favorites };
  }
  if (url.pathname === "/config" && method === "GET") {
    const config = await readConfigFiles(directory);
    const answer = { directory, entries: config.entries, files: config.files };
    return { status: 200, body: answer };
  }
  if (url.pathname === "/config/server" && method === "POST") {
    const parsed = JSON.parse(body || "{}");
    const result = await patchServer(directory, parsed);
    if ("error" in result)
      return { status: result.status, body: { message: result.error } };
    return { status: 200, body: result };
  }
  if (url.pathname === "/focus" && method === "POST") {
    let parsed;
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
      return { status: 400, body: { message: "Send JSON." } };
    }
    const callId = typeof parsed.callId === "string" ? parsed.callId.trim() : "";
    if (!callId)
      return { status: 400, body: { message: "Send a call id." } };
    pendingFocus = {
      callId,
      sessionID: typeof parsed.sessionID === "string" ? parsed.sessionID : undefined,
      directory: typeof parsed.directory === "string" ? parsed.directory : undefined,
      at: Date.now()
    };
    return { status: 200, body: { ok: true } };
  }
  if (url.pathname === "/focus" && method === "GET") {
    const focus = pendingFocus;
    pendingFocus = null;
    const fresh = Boolean(focus && Date.now() - focus.at < 60000);
    const matches = !focus?.directory || !directory || sameDir(focus.directory, directory);
    return { status: 200, body: { focus: fresh && matches ? focus : null } };
  }
  if (url.pathname === "/tools/call" && method === "POST") {
    return runToolCall(directory, body);
  }
  return { status: 404, body: { message: "Not found." } };
};
var runToolCall = async (directory, body) => {
  let parsed;
  try {
    parsed = JSON.parse(body || "{}");
  } catch {
    return { status: 400, body: { message: "Send JSON." } };
  }
  const server = typeof parsed.server === "string" ? parsed.server.trim() : "";
  const tool = typeof parsed.tool === "string" ? parsed.tool.trim() : "";
  const target = typeof parsed.directory === "string" && parsed.directory ? parsed.directory : directory;
  const sessionID = typeof parsed.sessionID === "string" && parsed.sessionID ? parsed.sessionID : undefined;
  if (!server || !tool)
    return { status: 400, body: { message: "Send a server and a tool name." } };
  const args = parsed.arguments && typeof parsed.arguments === "object" && !Array.isArray(parsed.arguments) ? parsed.arguments : {};
  const config = await readConfigFiles(target);
  const node = config.nodes.get(server);
  if (node?.entry.disabled)
    return { status: 400, body: { message: `${server} is disabled in the config.` } };
  const direct = async () => {
    if (!node)
      throw new Error(`No MCP entry named “${server}” in this config.`);
    return callMcpTool({
      name: node.entry.name,
      type: node.entry.type,
      url: node.entry.url,
      command: node.entry.command,
      cwd: node.entry.cwd ?? target ?? undefined,
      environment: node.entry.environment,
      headers: node.entry.headers
    }, tool, args);
  };
  const startedAt = Date.now();
  let answer = null;
  let failure = "";
  let via = "opencode";
  const runners = await runnersFor(target, server, tool);
  let lastError = "";
  for (const runner of runners) {
    try {
      const result = await callToolThroughRuntime(runner, server, tool, args, sessionID);
      if (result.ok) {
        answer = { ok: true, text: result.text, isError: result.isError, durationMs: result.durationMs };
        failure = "";
        lastError = "";
        break;
      }
      const message = result.message ?? "The tool failed.";
      if (!failure)
        failure = message;
      if (!LAUNCH_FAILURE.test(message))
        break;
      lastError = message;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (error.unreachable)
        continue;
      failure = lastError;
      break;
    }
  }
  if (!answer && !failure) {
    if (node) {
      via = "direct";
      try {
        answer = await direct();
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
    } else if (runners.length === 0) {
      return {
        status: 404,
        body: { message: `No MCP entry named “${server}” in this config, and no running OpenCode runtime reports it.` }
      };
    }
  }
  if (!answer && !failure)
    failure = lastError || "No OpenCode runtime answered.";
  const endedAt = Date.now();
  let input = "";
  try {
    input = Object.keys(args).length > 0 ? JSON.stringify(args) : "{}";
  } catch {
    input = "";
  }
  await appendManualCall({
    id: `manual_${endedAt}_${Math.random().toString(16).slice(2, 8)}`,
    sessionID: `manual:${target ?? ""}`,
    sessionTitle: "Run from MCP Console",
    server,
    tool,
    toolID: `${server}_${tool}`,
    startedAt,
    endedAt,
    status: failure ? "error" : answer?.isError ? "error" : "completed",
    input: input.slice(0, 4000),
    output: answer?.text ? answer.text.slice(0, 2000) : undefined,
    error: failure ? failure.slice(0, 300) : undefined,
    via,
    directory: target ?? ""
  });
  if (failure)
    return { status: 502, body: { message: failure, via } };
  return {
    status: 200,
    body: {
      ok: true,
      text: answer?.text ?? "",
      isError: answer?.isError === true,
      durationMs: answer?.durationMs ?? endedAt - startedAt,
      via
    }
  };
};
var cleanup = async () => {
  try {
    const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
    for (const name of await fs.readdir(INSTANCES)) {
      const file = path.join(INSTANCES, name);
      const info = await fs.stat(file).catch(() => null);
      if (info && info.mtimeMs < cutoff)
        await fs.unlink(file).catch(() => {
          return;
        });
    }
  } catch {}
};
var server = http.createServer((request, response) => {
  if (request.headers.authorization !== `Bearer ${TOKEN}`) {
    response.writeHead(401).end();
    return;
  }
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
    if (body.length > 1e6)
      request.destroy();
  });
  request.on("end", () => {
    routes(request, body).then((answer) => {
      response.writeHead(answer.status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(answer.body));
    }).catch((error) => {
      response.writeHead(500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ message: error instanceof Error ? error.message : "The service failed." }));
    });
  });
});
cleanup();
server.listen(PORT, "127.0.0.1");
