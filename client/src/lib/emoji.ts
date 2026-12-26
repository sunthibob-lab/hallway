// A small, school-friendly set. The Mac's own picker (Control-Command-Space) has the rest.
const raw: Record<string, string> = {
  Faces:
    '😀 grin happy|😃 smile happy|😄 laugh happy|😁 beam|😆 laughing|😅 sweat nervous|😂 joy lol tears|🤣 rofl lol|🙂 slight smile|🙃 upside down|😉 wink|😊 blush|😇 angel halo|🥰 love hearts|😍 heart eyes|🤩 star struck wow|😋 yum|😛 tongue|😜 silly wink|🤪 zany|🤓 nerd glasses|😎 cool sunglasses|🥳 party birthday|🤔 thinking hmm|🤨 eyebrow suspicious|😐 neutral|😑 expressionless|😶 no words|🙄 eye roll|😏 smirk|😬 grimace awkward|😌 relieved|😔 sad pensive|😪 sleepy|😴 sleep tired zzz|🤒 sick|🤕 hurt|🤧 sneeze|🥵 hot|🥶 cold|🤯 mind blown|😕 confused|😟 worried|🙁 frown|😮 wow surprised|😳 flushed|🥺 pleading please|😢 cry sad|😭 sob crying|😱 scream scared|😤 huff|😡 angry mad|🤖 robot|👻 ghost|💀 skull dead|🫠 melting|🫡 salute|🫣 peek',
  Hands:
    '👍 thumbs up yes good|👎 thumbs down no|👌 ok|✌️ peace|🤞 fingers crossed luck|🤟 love you|🤙 call me|👋 wave hi hello bye|🙌 celebrate hands|👏 clap|🙏 thanks please|🤝 handshake deal|💪 strong muscle|👀 eyes look|🧠 brain smart|🫶 heart hands|👉 point right|👆 point up|✋ hand stop|🤷 shrug idk|🤦 facepalm|🙋 raise hand question|🙅 no nope|💁 info|🏃 run late',
  School:
    '📚 books study|📖 book read|📝 memo notes homework|✏️ pencil write|🖍️ crayon|📎 paperclip|📐 triangle math|📏 ruler|🧮 abacus math|🔬 microscope science|🔭 telescope|🧪 test tube chemistry|🧬 dna biology|⚗️ chemistry|🌍 earth geography|🗺️ map|💻 laptop computer|⌨️ keyboard|🖨️ printer|📊 chart|📈 up graph|📅 calendar date|⏰ alarm clock late|⏳ hourglass time|🎒 backpack|🏫 school|🚌 bus|🎓 graduation|🏆 trophy win|🥇 gold first|🎨 art paint|🎭 theater drama|🎵 music note|🎸 guitar|🎹 piano|🎤 microphone sing|🎧 headphones',
  Fun: '🎉 party tada congrats|🎊 confetti|🎂 cake birthday|🎁 gift present|🎈 balloon|🎮 game controller|🕹️ joystick|🎲 dice|🧩 puzzle|♟️ chess|⚽ soccer football|🏀 basketball|🏈 football|⚾ baseball|🎾 tennis|🏐 volleyball|🏓 ping pong|🏸 badminton|🥊 boxing|🛹 skateboard|🚴 bike|🏊 swim|🎬 movie|📷 camera photo|🚀 rocket launch|✨ sparkles',
  Food: '🍕 pizza|🍔 burger|🍟 fries|🌭 hot dog|🌮 taco|🌯 burrito|🍜 ramen noodles|🍣 sushi|🍩 donut|🍪 cookie|🍫 chocolate|🍿 popcorn|🍦 ice cream|🧁 cupcake|🍎 apple teacher|🍌 banana|🍓 strawberry|🥑 avocado|☕ coffee|🧋 boba tea|🥤 drink soda|💧 water',
  Nature: '🐶 dog|🐱 cat|🐭 mouse|🐹 hamster|🐰 rabbit bunny|🦊 fox|🐻 bear|🐼 panda|🐸 frog|🐵 monkey|🐧 penguin|🦆 duck|🦉 owl|🐢 turtle|🐙 octopus|🦈 shark|🦖 dinosaur trex|🐝 bee|🦋 butterfly|🌸 flower blossom|🌻 sunflower|🌵 cactus|🌳 tree|🍂 leaves fall|⭐ star|🌈 rainbow|☀️ sun|🌧️ rain|❄️ snow|⚡ lightning|🔥 fire lit|🌙 moon night',
  Signs: '❤️ heart love red|🧡 orange heart|💛 yellow heart|💚 green heart|💙 blue heart|💜 purple heart|🖤 black heart|🤍 white heart|💔 broken heart|💯 hundred perfect|✅ check done yes|❌ cross no wrong|❓ question|❗ exclamation|⚠️ warning|💡 idea light|🔔 bell|🔕 mute bell|📌 pin|🔗 link|💬 speech chat|💤 zzz sleep|🆘 sos help|➕ plus|➖ minus|🔴 red|🟡 yellow|🟢 green',
}

export interface Emoji {
  char: string
  words: string
}
export const EMOJI: [group: string, list: Emoji[]][] = Object.entries(raw).map(([group, s]) => [
  group,
  s.split('|').map((x) => {
    const at = x.indexOf(' ')
    return { char: x.slice(0, at), words: x.slice(at + 1) }
  }),
])
export const ALL_EMOJI = EMOJI.flatMap(([, list]) => list)
export const QUICK = ['👍', '❤️', '😂', '😮', '🎉', '👀']

/** One to three emoji alone in a message are shown large. */
export const isJustEmoji = (s: string) => s.length < 24 && /^(?:(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})(?:\ufe0f|\p{Emoji_Modifier}|\u200d\p{Extended_Pictographic})*\s*){1,3}$/u.test(s)
