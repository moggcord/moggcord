/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

const MAX_MESSAGE_LENGTH = 2000;
const KEPT_RE = /(<(?:a?:\w+:|t:|id:|[@#/])[^>]*>|https?:\/\/\S+|www\.\S+|@everyone|@here)/i;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ALPHABETS = {
    fraktur: "𝔄𝔅ℭ𝔇𝔈𝔉𝔊ℌℑ𝔍𝔎𝔏𝔐𝔑𝔒𝔓𝔔ℜ𝔖𝔗𝔘𝔙𝔚𝔛𝔜ℨ𝔞𝔟𝔠𝔡𝔢𝔣𝔤𝔥𝔦𝔧𝔨𝔩𝔪𝔫𝔬𝔭𝔮𝔯𝔰𝔱𝔲𝔳𝔴𝔵𝔶𝔷",
    squared: "🅰🅱🅲🅳🅴🅵🅶🅷🅸🅹🅺🅻🅼🅽🅾🅿🆀🆁🆂🆃🆄🆅🆆🆇🆈🆉🅰🅱🅲🅳🅴🅵🅶🅷🅸🅹🅺🅻🅼🅽🅾🅿🆀🆁🆂🆃🆄🆅🆆🆇🆈🆉",
    circled: "ⒶⒷⒸⒹⒺⒻⒼⒽⒾⒿⓀⓁⓂⓃⓄⓅⓆⓇⓈⓉⓊⓋⓌⓍⓎⓏⓐⓑⓒⓓⓔⓕⓖⓗⓘⓙⓚⓛⓜⓝⓞⓟⓠⓡⓢⓣⓤⓥⓦⓧⓨⓩ",
    boldItalic: "𝘼𝘽𝘾𝘿𝙀𝙁𝙂𝙃𝙄𝙅𝙆𝙇𝙈𝙉𝙊𝙋𝙌𝙍𝙎𝙏𝙐𝙑𝙒𝙓𝙔𝙕𝙖𝙗𝙘𝙙𝙚𝙛𝙜𝙝𝙞𝙟𝙠𝙡𝙢𝙣𝙤𝙥𝙦𝙧𝙨𝙩𝙪𝙫𝙬𝙭𝙮𝙯",
    custom1: "ABᄃƧΣFGΉIJKᄂMПӨPQЯΛƬЦVЩXYZabcdefghijklmnopqrstuvwxyz",
    custom2: "₳฿₵ĐɆ₣₲ⱧłJ₭Ⱡ₥₦Ø₱QⱤ₴₮ɄV₩ӾɎⱫabcdefghijklmnopqrstuvwxyz",
    custom3: "卂乃匚ᗪ乇千Ꮆ卄丨ﾌҜㄥ爪几卩卩Ɋ尺丂ㄒㄩᐯ山乂ㄚ乙abcdefghijklmnopqrstuvwxyz",
    fullWidth: "ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ",
};
const MARKS = {
    zalgo: ["\u0334\u033a\u030f\u0309\u0308\u0301", "\u0335\u0326\u033c\u0306\u0346\u030a\u034a\u033d"],
    strikethrough: ["", "\u0336"],
};

type TextStyle = keyof typeof ALPHABETS | keyof typeof MARKS;

const settings = definePluginSettings({
    textStyle: {
        type: OptionType.SELECT,
        description: "Choose which text style to use",
        options: [
            { label: "Fraktur (Gothic)", value: "fraktur", default: true },
            { label: "Zalgo (Cursed)", value: "zalgo" },
            { label: "Squared", value: "squared" },
            { label: "Circled", value: "circled" },
            { label: "Bold Italic", value: "boldItalic" },
            { label: "Custom Style 1", value: "custom1" },
            { label: "Custom Style 2", value: "custom2" },
            { label: "Custom Style 3", value: "custom3" },
            { label: "Full Width", value: "fullWidth" },
            { label: "Strikethrough", value: "strikethrough" },
        ],
    },
});

function styleText(text: string, style: TextStyle) {
    if (style in MARKS) {
        const [before, after] = MARKS[style];
        return text.replace(/[a-z]/gi, letter => before + letter + after);
    }

    const alphabet = [...ALPHABETS[style]];
    return text.replace(/[a-z]/gi, letter => alphabet[LETTERS.indexOf(letter)]);
}

export function styleMessage(content: string, style: TextStyle) {
    const styled = content.split(KEPT_RE).map((part, i) => i % 2 ? part : styleText(part, style)).join("");
    return [...styled].length > MAX_MESSAGE_LENGTH ? content : styled;
}

export default definePlugin({
    name: "TextStyles",
    description: "Sends your messages in a text style such as Fraktur, Zalgo or Squared.",
    authors: [{ name: "Moggcord", id: 0n }, { name: "irritably", id: 928787166916640838n }],
    settings,

    onBeforeMessageSend(_channelId, message) {
        message.content = styleMessage(message.content, settings.store.textStyle as TextStyle);
    },
});
