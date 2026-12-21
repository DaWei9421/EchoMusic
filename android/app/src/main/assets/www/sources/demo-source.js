/**
 * 回声音源 · 内置示例源（LX Music 风格音源脚本）
 * ------------------------------------------------------------
 * 这是一个遵循 LX Music 自定义源接口的演示脚本：
 *   - 通过 lx.on(EVENT_NAMES.request, handler) 响应 musicUrl 请求
 *   - 通过 lx.send(EVENT_NAMES.inited, ...) 上报可用平台与音质
 * 额外扩展了两个可选动作（导入的第三方源也可以实现）：
 *   - search : 在线搜索，返回 { list: [...] }
 *   - lyric  : 获取歌词，返回 LRC 文本
 * 本示例源使用应用内置的原创演示音乐，完全离线可用。
 *
 * @name 回声音源 · 示例源
 * @description 应用自带的离线示例音源（4 首原创演示曲目），遵循 LX Music 自定义源接口，可用于体验搜索、播放、歌词与下载流程。
 * @version 1.0.0
 * @author EchoMusic
 */
const { EVENT_NAMES, on, send } = globalThis.lx

const ASSET = p => 'assets/demo/' + p

const TRACKS = [
  { id: 'night-radio', name: '凌晨三点的城市', singer: '深夜电台', albumName: '回声·夜间频道', duration: 59343, color: '#3a1d5c' },
  { id: 'paper-plane', name: '纸飞机飞过夏天', singer: '林间雾', albumName: '夏日备忘录', duration: 56540, color: '#39a0ed' },
  { id: 'tide-letter', name: '潮汐来信', singer: '海岸线计划', albumName: '写给海的第七封信', duration: 55533, color: '#1e7f8f' },
  { id: 'rain-lamp', name: '雨夜便利店', singer: '回声音乐人', albumName: '城市慢速带', duration: 59042, color: '#2c3550' },
]

const LYRICS = {
  'night-radio': `[00:00.50]凌晨三点的城市
[00:04.20]路灯把影子拉得很长
[00:08.40]便利店的灯还亮着
[00:12.60]像一封没寄出的信
[00:17.00]我数着窗外的车声
[00:21.20]每一辆都开往别处
[00:25.60]电台里有人在说晚安
[00:29.80]可我还醒在这座城
[00:34.20]凌晨三点 城市醒着
[00:38.60]霓虹是它浅浅的呼吸
[00:43.00]我把心事调成静音
[00:47.20]等天亮 等一场好梦
[00:51.60]晚安 未眠的人
[00:55.20]晚安 这座城市`,
  'paper-plane': `[00:00.50]折一架纸飞机
[00:04.00]写下整个夏天的名字
[00:08.20]风从操场的尽头吹来
[00:12.40]把它带向更高的云
[00:16.80]纸飞机飞过夏天
[00:21.00]飞过蝉鸣和汽水味的风
[00:25.40]我们追着它跑过操场
[00:29.60]跑过还没说出口的再见
[00:34.00]阳光落在课桌的边角
[00:38.20]粉笔灰慢慢落下
[00:42.60]纸飞机飞过夏天
[00:46.80]把年少轻轻放在风里
[00:51.20]等多年以后 再想起
[00:54.50]那个追着风的自己`,
  'tide-letter': `[00:00.50]潮汐来信
[00:04.40]写在没有地址的信笺
[00:08.80]海浪一行一行地读
[00:13.20]又一行一行地藏起
[00:17.80]我把思念折成小船
[00:22.20]放进月色铺成的海
[00:26.60]它漂过很远的灯塔
[00:31.00]漂向你说过的那片岸
[00:35.60]潮来的时候 我想你
[00:40.00]潮退的时候 我等你
[00:44.40]这封没有落款的信
[00:48.80]海会替我轻轻递给你
[00:53.20]听 那是海的回声`,
  'rain-lamp': `[00:00.50]雨下了一整夜
[00:04.20]把街道洗成一面镜子
[00:08.60]便利店的屋檐下
[00:12.80]站着几个等雨停的人
[00:17.20]关东煮冒着白色的气
[00:21.40]收音机放着旧歌
[00:25.80]玻璃窗上的雨滴
[00:30.00]一颗一颗 慢慢滑落
[00:34.40]雨夜便利店 亮着暖色的灯
[00:38.80]收留所有晚归的灵魂
[00:43.20]买一杯热咖啡 听雨声
[00:47.40]等这场雨 慢慢停
[00:51.80]等明天 慢慢来
[00:55.40]晚安 雨夜`,
}

const toLrcLine = t => t

const search = keyword => {
  const kw = String(keyword || '').trim().toLowerCase()
  const list = TRACKS.filter(t => !kw ||
    t.name.toLowerCase().includes(kw) ||
    t.singer.toLowerCase().includes(kw) ||
    t.albumName.toLowerCase().includes(kw)
  ).map(t => ({
    id: t.id,
    name: t.name,
    singer: t.singer,
    albumName: t.albumName,
    duration: t.duration,
    img: ASSET('covers/' + t.id + '.svg'),
    url: ASSET('music/' + t.id + '.mp3'),
    color: t.color,
    raw: { songmid: t.id, id: t.id },
  }))
  return { list }
}

on(EVENT_NAMES.request, ({ action, info }) => {
  switch (action) {
    case 'musicUrl': {
      const id = info && info.musicInfo && (info.musicInfo.id || info.musicInfo.songmid)
      const t = TRACKS.find(x => x.id === id)
      if (!t) return Promise.reject(new Error('示例源中没有这首歌'))
      return ASSET('music/' + t.id + '.mp3')
    }
    case 'search':
      return search(info && info.keyword)
    case 'lyric': {
      const id = info && info.musicInfo && (info.musicInfo.id || info.musicInfo.songmid)
      return LYRICS[id] || ''
    }
    default:
      return Promise.reject(new Error('未知动作: ' + action))
  }
})

send(EVENT_NAMES.inited, {
  status: true,
  openDevTools: false,
  sources: {
    demo: {
      name: '示例音源',
      type: 'music',
      actions: ['musicUrl', 'search', 'lyric'],
      qualitys: ['128k', '320k', 'flac'],
    },
  },
})
