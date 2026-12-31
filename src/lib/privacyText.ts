/**
 * The privacy policy, apart from strings.ts so that only its page loads it.
 * It says what the code does. Change it together with: what a room shares or stores (useRoom.ts, roomSnapshot.ts), the
 * services the functions ask, anything new in localStorage, and what the desktop app downloads or keeps.
 */
export interface PolicySection { title: string; body: string[]; list?: string[]; links?: [label: string, url: string][] }
export interface Policy { title: string; updated: string; summary: string[]; sections: PolicySection[] }

const LINKS = {
  google: 'https://policies.google.com/privacy',
  youtube: 'https://www.youtube.com/t/terms',
  supabase: 'https://supabase.com/privacy',
  vercel: 'https://vercel.com/legal/privacy-policy',
  issues: 'https://github.com/BossTheDev2209/karaoke-connect/issues',
};

export const PRIVACY: Record<'en' | 'th', Policy> = {
  en: {
    title: 'Privacy',
    updated: 'Last updated 30 December 2026',
    summary: [
      'KodHard has no accounts, no ads and no analytics.',
      'Your nickname and the songs you add are shared with your room, and a room is open to anyone who has its code.',
      'Songs, lyrics and pictures come from other services, which see the requests made to them.',
    ],
    sections: [
      {
        title: 'What a room shares and stores',
        body: [
          'When you enter a room, the people in it see your nickname, a random ID and picture made for this visit, and whether your device is the stage or a remote.',
          'The room code, the song queue with the nickname of whoever added each song, the playback position, lyrics someone chose for a song, and whether the next song plays by itself are saved in our database, so a room survives a reload. Anyone who types the code can see and change them. Codes have only four characters, so do not use a nickname you would not want a stranger to read.',
          'When you set the lyric timing of a song, the timing is saved with the video ID, which lyrics it fits and the time you set it, and used in every room that plays that video with the same lyrics. Your nickname and room code are not saved with it, and anyone can change it.',
          'Saved rooms are not deleted automatically yet. You can take songs out of the queue at any time, or ask us to delete a room.',
        ],
      },
      {
        title: 'Optional duets',
        body: [
          'The room shares your singer or listener role and playback timing to keep music together. Listening to the backing track does not turn on your microphone.',
          'Start or join a duet to share microphone audio with one partner. Share the duet code privately. Anyone in the room with that code could join first. Mute stops sending your voice. Leave the duet to release the microphone.',
          'The app uses WebRTC. Supabase carries encrypted connection messages. A connection service such as Google STUN sees your IP address. Your partner may see it too. If a relay is configured, it can carry encrypted audio. KodHard does not record your duet.',
        ],
      },
      {
        title: 'What stays on your device',
        body: ['Your browser keeps the following for this site. Clearing the site data in your browser removes it.'],
        list: [
          'Your nickname and random ID, until you close the tab or leave the room.',
          'Language, volume, speaker, search, lyric and vocal settings, including how lyrics show for Thai songs and for other songs, and whether queue messages are on.',
          'Playlists you saved, lyrics already loaded, and a copy of lyric timing used in your rooms.',
        ],
      },
      {
        title: 'Search, lyrics and playlists',
        body: [
          'What you type in song search goes to our server and from there to the YouTube API. The words also appear in our server logs, without your nickname or room code.',
          'To find lyrics, we send the song title, channel name, length and video ID to our server, which can look up the recording on YouTube Music and asks LyricsPlus, Paxsenix (Apple Music), lrcmux and LRCLIB. If you search for lyrics yourself, your browser asks LRCLIB directly, and our server asks the other sources with the song and artist names of what LRCLIB found, or the ones you typed.',
          'If you paste a playlist link, our server reads that public playlist from Spotify, Apple Music or YouTube, and searches YouTube for the songs you add.',
          'Voice search uses the speech recognition of your browser. Depending on the browser, its maker may receive the recording. We only get the words.',
        ],
      },
      {
        title: 'YouTube and other services',
        body: [
          'KodHard uses YouTube API Services. Videos and thumbnails load from YouTube, so Google receives your IP address and may set cookies in its player. By using KodHard you also agree to the YouTube Terms of Service, and the Google Privacy Policy applies to what Google receives.',
          'The site is hosted by Vercel, and its database, live connection and server functions by Supabase. Like any host they process your IP address, and they may keep it in their logs. Profile pictures are drawn by DiceBear, which receives your IP address and the random ID, not your nickname.',
        ],
        links: [
          ['Google Privacy Policy', LINKS.google],
          ['YouTube Terms of Service', LINKS.youtube],
          ['Supabase privacy policy', LINKS.supabase],
          ['Vercel privacy policy', LINKS.vercel],
        ],
      },
      {
        title: 'The Windows app',
        body: [
          'The app shows this same site, so everything above applies. It also plays sound and removes vocals on your own PC.',
        ],
        list: [
          'Songs are loaded from YouTube straight to your PC. Vocal removal processes the song locally.',
          'Finished instrumentals (up to about 4 GB), settings and a short technical log are kept in the app’s folder on your PC.',
          'The app downloads its updates and vocal models from GitHub, and checks YouTube’s download tool for updates. GitHub receives your IP address.',
          'Signing in to YouTube is optional. You type your password on Google’s own page, the sign-in stays on your PC, and it is used only when YouTube refuses a song. You can sign out in Room settings.',
          'Showing the song on Discord is off until you turn it on. Then Discord gets the song title, channel, picture address and playing time, and your Discord settings decide who sees them. The room code is not sent.',
          '“Copy log” only copies text for you to paste. It leaves out nicknames, room codes and web addresses, and nothing is sent by itself.',
        ],
      },
      {
        title: 'What we do not do',
        body: ['We do not sell your data, show ads, or build a profile of you. We ask for the microphone for voice search and when you start or join a duet.'],
      },
      {
        title: 'Questions and deletion',
        body: [
          'KodHard is run by BossTheDev2209. To ask a question, or to have a room deleted, open an issue on GitHub. Issues are public, so leave out anything private.',
          'If the way we handle data changes, this page changes with it, and so does the date at the top.',
        ],
        links: [['Contact us on GitHub', LINKS.issues]],
      },
    ],
  },
  th: {
    title: 'ความเป็นส่วนตัว',
    updated: 'แก้ไขล่าสุด 30 ธันวาคม 2026',
    summary: [
      'KodHard ไม่มีบัญชีผู้ใช้ ไม่มีโฆษณา และไม่มีระบบเก็บสถิติผู้ใช้',
      'ชื่อเล่นและเพลงที่คุณเพิ่มจะเห็นกันทั้งห้อง และใครก็ตามที่มีรหัสห้องเข้ามาได้',
      'เพลง เนื้อเพลง และรูปภาพมาจากบริการอื่น บริการเหล่านั้นจะเห็นคำขอที่ส่งไปหา',
    ],
    sections: [
      {
        title: 'สิ่งที่ห้องแชร์และเก็บไว้',
        body: [
          'เมื่อคุณเข้าห้อง คนในห้องจะเห็นชื่อเล่น รหัสสุ่มกับรูปที่สร้างขึ้นสำหรับครั้งนี้ และเห็นว่าเครื่องของคุณเป็นจอหลักหรือรีโมต',
          'รหัสห้อง คิวเพลงพร้อมชื่อเล่นของคนที่เพิ่มแต่ละเพลง ตำแหน่งที่เล่นอยู่ เนื้อเพลงที่มีคนเลือกให้เพลง และการตั้งค่าเล่นเพลงถัดไปอัตโนมัติ จะเก็บในฐานข้อมูลของเรา เพื่อให้ห้องยังอยู่เมื่อโหลดหน้าใหม่ ใครที่พิมพ์รหัสห้องก็ดูและแก้ได้ รหัสมีแค่ 4 ตัว จึงไม่ควรใช้ชื่อเล่นที่ไม่อยากให้คนแปลกหน้าเห็น',
          'เมื่อคุณปรับจังหวะเนื้อเพลง เราจะเก็บจังหวะนั้นพร้อมรหัสวิดีโอ ข้อมูลว่าใช้กับเนื้อเพลงชุดไหน และเวลาที่ปรับ แล้วใช้ในทุกห้องที่เปิดวิดีโอนั้นด้วยเนื้อเพลงชุดเดียวกัน เราไม่เก็บชื่อเล่นหรือรหัสห้องไว้ด้วย และใครก็แก้จังหวะได้',
          'ตอนนี้ยังไม่มีการลบห้องที่เก็บไว้โดยอัตโนมัติ คุณเอาเพลงออกจากคิวได้ตลอด หรือแจ้งให้เราลบห้องได้',
        ],
      },
      {
        title: 'ร้องคู่',
        body: [
          'ห้องแชร์บทบาทผู้ร้องหรือผู้ฟังและตำแหน่งเล่นเพลงเพื่อให้จังหวะตรงกัน การฟังเพลงอย่างเดียวไม่เปิดไมโครโฟน',
          'เมื่อกดเริ่มหรือเข้าร่วมร้องคู่ คุณจะแชร์เสียงไมโครโฟนกับอีกคนเดียว ส่งรหัสร้องคู่ให้เพื่อนทางข้อความส่วนตัว เพราะใครในห้องที่มีรหัสก็อาจเข้ามาก่อนได้ กดปิดไมค์เพื่อหยุดส่งเสียง หรือออกจากการร้องคู่เพื่อเลิกใช้ไมโครโฟน',
          'แอปใช้ WebRTC และส่งข้อมูลเชื่อมต่อที่เข้ารหัสผ่าน Supabase บริการช่วยเชื่อมต่อ เช่น Google STUN จะเห็น IP address ของคุณ และคู่ร้องอาจเห็นด้วย หากตั้งค่าเซิร์ฟเวอร์ส่งต่อไว้ เสียงที่เข้ารหัสอาจผ่านเซิร์ฟเวอร์นั้น KodHard ไม่บันทึกเสียงร้องคู่',
        ],
      },
      {
        title: 'สิ่งที่อยู่ในเครื่องของคุณ',
        body: ['เบราว์เซอร์จะเก็บข้อมูลต่อไปนี้ไว้สำหรับเว็บนี้ นอกจากจังหวะเนื้อเพลงแล้ว ข้อมูลในรายการนี้ไม่ได้ส่งมาให้เรา ถ้าล้างข้อมูลเว็บไซต์ในเบราว์เซอร์ก็จะหายไป'],
        list: [
          'ชื่อเล่นและรหัสสุ่ม จนกว่าจะปิดแท็บหรือออกจากห้อง',
          'การตั้งค่าภาษา เสียง ลำโพง การค้นหา เนื้อเพลง และการตัดเสียงร้อง รวมถึงวิธีแสดงเนื้อเพลงของเพลงไทยกับเพลงอื่น และการเปิดปิดข้อความแจ้งเรื่องคิว',
          'เพลย์ลิสต์ที่บันทึกไว้ เนื้อเพลงที่เคยโหลด และสำเนาจังหวะเนื้อเพลงที่ใช้ในห้องของคุณ',
        ],
      },
      {
        title: 'การค้นหา เนื้อเพลง และเพลย์ลิสต์',
        body: [
          'คำที่พิมพ์ค้นหาเพลงจะส่งไปที่เซิร์ฟเวอร์ของเรา แล้วส่งต่อไปที่ YouTube API คำค้นจะอยู่ในบันทึกของเซิร์ฟเวอร์ด้วย แต่ไม่มีชื่อเล่นหรือรหัสห้อง',
          'ตอนหาเนื้อเพลง เราส่งชื่อเพลง ชื่อช่อง ความยาว และรหัสวิดีโอไปที่เซิร์ฟเวอร์ของเรา แล้วเซิร์ฟเวอร์อาจค้นหาเพลงใน YouTube Music และสอบถาม LyricsPlus, Paxsenix (Apple Music), lrcmux และ LRCLIB ถ้าคุณค้นเนื้อเพลงเอง เบราว์เซอร์จะถาม LRCLIB โดยตรง และเซิร์ฟเวอร์ของเราจะถามแหล่งอื่นด้วย โดยใช้ชื่อเพลงและชื่อศิลปินจากผลที่ LRCLIB พบ หรือที่คุณพิมพ์',
          'ถ้าคุณวางลิงก์เพลย์ลิสต์ เซิร์ฟเวอร์ของเราจะอ่านเพลย์ลิสต์สาธารณะนั้นจาก Spotify, Apple Music หรือ YouTube แล้วค้นหาเพลงที่คุณเพิ่มใน YouTube',
          'การค้นหาด้วยเสียงใช้ระบบฟังเสียงของเบราว์เซอร์ ผู้พัฒนาเบราว์เซอร์บางรายอาจได้รับเสียงที่บันทึก เราได้เฉพาะข้อความ',
        ],
      },
      {
        title: 'YouTube และบริการอื่น',
        body: [
          'KodHard ใช้ YouTube API Services วิดีโอและรูปปกโหลดจาก YouTube ดังนั้น Google จะได้รับ IP address ของคุณ และอาจตั้งคุกกี้ในตัวเล่น เมื่อใช้ KodHard ถือว่าคุณยอมรับข้อกำหนดในการให้บริการของ YouTube ด้วย และข้อมูลที่ Google ได้รับเป็นไปตามนโยบายความเป็นส่วนตัวของ Google',
          'เว็บนี้อยู่บน Vercel ส่วนฐานข้อมูล การเชื่อมต่อสด และฟังก์ชันเซิร์ฟเวอร์อยู่บน Supabase ผู้ให้บริการเหล่านี้ประมวลผล IP address ของคุณ และอาจเก็บไว้ในบันทึก รูปโปรไฟล์วาดโดย DiceBear ซึ่งได้รับ IP address และรหัสสุ่ม แต่ไม่ได้รับชื่อเล่น',
        ],
        links: [
          ['นโยบายความเป็นส่วนตัวของ Google', LINKS.google],
          ['ข้อกำหนดในการให้บริการของ YouTube', LINKS.youtube],
          ['นโยบายความเป็นส่วนตัวของ Supabase', LINKS.supabase],
          ['นโยบายความเป็นส่วนตัวของ Vercel', LINKS.vercel],
        ],
      },
      {
        title: 'แอป Windows',
        body: [
          'แอปเปิดเว็บเดียวกันนี้ ทุกข้อด้านบนจึงใช้กับแอปด้วย และแอปยังเล่นเสียงกับตัดเสียงร้องในเครื่องของคุณเอง',
        ],
        list: [
          'เพลงโหลดจาก YouTube มาที่เครื่องของคุณโดยตรง การตัดเสียงร้องทำในเครื่อง',
          'เพลงที่ตัดเสียงร้องแล้ว (สูงสุดประมาณ 4 GB) การตั้งค่า และบันทึกทางเทคนิคสั้น ๆ เก็บอยู่ในโฟลเดอร์ของแอปในเครื่อง',
          'แอปดาวน์โหลดอัปเดตและโมเดลตัดเสียงร้องจาก GitHub และตรวจอัปเดตของเครื่องมือโหลด YouTube ดังนั้น GitHub จะได้รับ IP address ของคุณ',
          'การเข้าสู่ระบบ YouTube ไม่บังคับ คุณพิมพ์รหัสผ่านในหน้าของ Google เอง การเข้าสู่ระบบเก็บอยู่ในเครื่องของคุณ และใช้เฉพาะตอนที่ YouTube ไม่ยอมให้โหลดเพลง ออกจากระบบได้ในการตั้งค่าห้อง',
          'การแสดงเพลงใน Discord ปิดไว้จนกว่าคุณจะเปิดเอง เมื่อเปิดแล้ว Discord จะได้รับชื่อเพลง ชื่อช่อง ที่อยู่รูปปก และเวลาที่เล่น ใครเห็นบ้างขึ้นอยู่กับการตั้งค่า Discord ของคุณ เราไม่ส่งรหัสห้อง',
          'ปุ่มคัดลอกบันทึกแค่คัดลอกข้อความให้คุณนำไปวางเอง ในนั้นไม่มีชื่อเล่น รหัสห้อง หรือที่อยู่เว็บ และไม่มีการส่งออกไปเอง',
        ],
      },
      {
        title: 'สิ่งที่เราไม่ทำ',
        body: ['เราไม่ขายข้อมูลของคุณ ไม่แสดงโฆษณา และไม่สร้างโปรไฟล์ของคุณ เราขอใช้ไมโครโฟนเมื่อคุณค้นหาด้วยเสียงหรือเริ่มหรือเข้าร่วมร้องคู่'],
      },
      {
        title: 'คำถามและการขอลบข้อมูล',
        body: [
          'KodHard ดูแลโดย BossTheDev2209 ถ้ามีคำถามหรืออยากให้ลบห้อง ให้เปิด issue ใน GitHub ทุกคนอ่าน issue ได้ จึงไม่ควรใส่ข้อมูลส่วนตัว',
          'ถ้าวิธีดูแลข้อมูลเปลี่ยนไป เราจะแก้หน้านี้พร้อมกับวันที่ด้านบน',
        ],
        links: [['ติดต่อเราใน GitHub', LINKS.issues]],
      },
    ],
  },
};
