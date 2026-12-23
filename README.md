# nodebb-plugin-rainbows

Add rainbows to your posts. Smile!

## Requirements

NodeBB 4.0.0 or greater.

## Install

Install the usual way, either using the ACP "Extend=>Plugins" page or using npm from your NodeBB home directory:

    npm i nodebb-plugin-rainbows

## Usage

Surround text with `-=` and `=-` to make a rainbow. This works in posts, signatures, chats and topic titles.

    -=Rainbow Text=-

There is a second form, `~[` and `]~`, which the composer button inserts. It does the same thing.

    ~[Rainbow Text]~

### Options

Options go in parentheses, separated by commas. With `-= =-` they come first, with `~[ ]~` they come last:

    -=(red,yellow,blue,range:3)Rainbow Text=-
    ~[Rainbow Text]~(red,yellow,blue,range:3)

| Option | What it does |
| --- | --- |
| A color | Adds that color to the rainbow. Any CSS color name, or a hex code such as `#ff69b4` or `#f6b`. With no colors, the full rainbow is used. |
| `range:{number}` | Repeats the colors every `{number}` characters instead of stretching them over the whole text. |
| `bg:{color}` | Puts the background color `{color}` behind the text. A color name or a hex code. |
| `mirror` | Repeats the colors in reverse at the end, so `red,blue,mirror` goes red, blue, red. |
| `theme:{name}` | Uses the colors and options saved as the theme `{name}`. |

If there's anything else in the parentheses, they're part of the text, so `-=(Solved) My question=-` keeps its `(Solved)`.

### Examples

A plain rainbow:

    -=Smile! With the power of smiles, the world becomes connected.=-

Several lines, with colors that repeat every 12 characters:

    -=(blue,lightblue,blue,range:12)If you can keep your head when all about you
    Are losing theirs and blaming it on you,
    If you can trust yourself when all men doubt you,
    But make allowance for their doubting too;=-

A theme, with a link in the middle. Links, images and embeds inside a rainbow keep working, and the colors carry on after them. NodeBB doesn't make a link of `-=https://example.com=-`, and before 4.4 not of any address right after `-=`, so write `~[https://example.com]~` there. Code is never colored, and `-=` or `=-` inside code or a divider like `-=-=-=-` is left alone:

    -=(theme:flutter)Here is a video in the middle of the rainbow
    https://youtu.be/ukCYa6BbyYA
    and the rainbow continues after...=-

A colored topic title. Put the markers in the title when you write the topic:

    -=Welcome to the forum=- please read the rules

### Limits

Each colored character adds some HTML to the page, so one post gets at most about 2,000 colored pieces. When a post has more rainbow text than that, neighboring characters share a color (on long text this looks the same), and any rainbow that still doesn't fit is shown without colors. A rainbow uses at most 100 colors.

Titles have their colors on topic pages and in topic lists. Everywhere else, such as in widgets, search results, notifications, emails and feeds, they're plain text. So are posts and chats in search results, notifications and emails, and posts sent to other servers.

## Settings and Themes

The plugin's settings are in the ACP under **Plugins > Rainbows**.

- **Posts**: turn rainbows in posts, signatures and chats on or off, and limit them to moderators.
- **Topic titles**: turn colored titles on or off, and limit them to moderators.
- **Tags**: give each tag its own color, made from its name. The hue and brightness settings adjust those colors.
- **Themes**: a theme has a name and a list of options, written the same way as in a post, for example `pink,white,pink,range:6`. Use it with `theme:{name}`.

Where rainbows are turned off, or the author is not allowed to use them, the markers are removed and the text is shown plain.

## Composer Button

A rainbow button is added to the composer's formatting bar. It opens a dialog where you pick colors from a set of swatches or a color picker and see a live preview. It then puts the rainbow around the selected text. If that already is a rainbow, or part of one, the new colors replace the old ones.
