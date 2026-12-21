import { lessonForDay } from './builtin-lessons.mjs'
import { notes } from './paper-notes.mjs'
import { sourceExcerpt } from './source.mjs'
import { opening as o, teaching as t, drills as d, feedback as f, close as c } from './workshops.mjs'
import { listening, sentenceNotes, links as l } from './listening.mjs'
import { builtinTrackPath } from '../../src/data/builtinAudioPlan.ts'

const question = text => ({ text, response: true })
const exercise = u => [question(u.practice), u.answer]
const caseStudy = u => [u.principle, u.example, u.contrast, ...exercise(u)]
const clip = path => ({path})
const english = clip('/static/audio/english.m4a')
const excerpt = i => ({...english, sentence: i})
const prompt = (name, voice) => clip('/static/' + (voice === 'original' ? 'audio' : 'deep') + '/' + name + '.m4a')

// Primary skill → worked example → counterexample → guided application.
// Adjacent cases are introduced explicitly as practice, never as source claims.
const pairs = {
  1:[5,9,13], 2:[6,10,26], 3:[27,7,11], 4:[8,20,24],
  5:[9,17,1], 6:[2,26,18], 7:[23,19,15], 8:[20,4,28],
  9:[5,17,21], 10:[2,6,22], 11:[15,27,23], 12:[20,16,28],
  13:[25,21,1], 14:[10,22,2], 15:[11,7,23], 16:[28,12,20],
  17:[5,21,9], 18:[6,10,26], 19:[7,15,23], 20:[8,12,4],
  21:[17,25,13], 22:[10,26,14], 23:[7,27,11], 24:[4,8,20],
  25:[13,21,17], 26:[2,22,6], 27:[3,11,15], 28:[16,20,24]
}
const researchDays = [27,20,18,8,20,8,12,20,14,8,3,19,15,20,12,4,8,20,8,3,27,11,8,20,12,20,4,12]
const research = Object.keys(notes)
function related(course) {
  const id = course.id.slice(7)
  const focus = !course.remote ? course.day : researchDays[research.indexOf(id)]
    ?? ({ai:8,psychology:3,expression:2,english:13})[course.track]
  const [x,y,z] = pairs[focus]
  const voiceDay = (focus % 4 === 2 ? [14,18,22,26].find(i=>![focus,x,y,z].includes(i)) : 2 + (Math.floor(focus/4) % 7)*4)
  return [focus,x,y,z,voiceDay].map(lessonForDay)
}

export function guide(course, session, voice) {
  const [u,x,y,z,s] = related(course)
  const remote = course.remote
  const morning = session === 'morning'
  const isEnglish = course.track === 'english' && !remote
  const note = notes[course.id.slice(7)]
  const source = remote && course.id !== 'remote-cbd22365b2951f1d' ? sourceExcerpt(course) : ''
  if (remote && !source && !note) throw Error('No complete source: ' + course.id)
  const reading = source ? {text:source,voice:'original'} : note?.[1]
  const topic = remote ? (note?.[0] ?? {text:course.title.replace(/…$/,'') + '.',voice:'original'})
    : clip(builtinTrackPath(course.day,session,voice))
  const slots = []
  const add = (start,end,items) => slots.push({start,end,items})
  if (isEnglish && morning) {
    for (let i = 0; i < 3; i++) {
      const at = i * 120
      add(at,at+6,[prompt('round-' + (i+1),voice)])
      add(at+6,at+120,[{...english,at:at+6},question(listening[i])])
    }
    add(360,420,[listening[3],u.principle])
    for (const [i, explanation] of sentenceNotes.entries()) {
      const start = 420+i*60
      add(start,start+60,[excerpt(i),explanation,excerpt(i),excerpt(i)])
    }
    add(1200,1320,[listening[4],u.example,...[0,1,2,3].flatMap(i=>[excerpt(i),excerpt(i)])])
    add(1320,1470,[u.contrast,...[4,5,6,7,8].flatMap(i=>[excerpt(i),excerpt(i)])])
    add(1470,1620,[...exercise(u),...[9,10,11,12].flatMap(i=>[excerpt(i),excerpt(i)])])
    add(1620,1788,[prompt('listen-recall',voice),u.transfer,question(c[3]),c[4],question(c[7]),c[6]])
  } else if (morning) {
    if (remote) {
      add(0,180,[o[3],topic,o[4],question(o[5]),question(t[21]),t[22]])
      add(180,1080,[
        t[15],reading,...(note && source ? [note[1]] : []),question(t[16]),t[17],
        question(t[18]),t[19],question(t[20]),...(note?[note[2]]:[]),
        l[0],...caseStudy(u),u.transfer,t[9],...caseStudy(x),
        question(t[10]),t[11],...caseStudy(y),question(t[12]),t[13], ...exercise(s),t[14]
      ])
    } else {
      add(0,120,[topic,o[0],o[1],question(o[2]),prompt('predict',voice)])
      add(120,1200,[
        t[0],u.principle,question(t[1]),u.example,question(t[2]),t[3],t[4],u.contrast,question(t[5]),
        t[6],question(u.practice),t[7],u.answer,t[8],u.transfer,
        t[9],...caseStudy(x),question(t[10]),t[11],...caseStudy(y),question(t[12]),
        t[13],...caseStudy(s),question(t[14])
      ])
    }
    add(remote?1080:1200,remote?1560:1620,[
      d[0],question(d[1]),d[2],question(d[3]),d[4],l[3],...exercise(z),
      question(d[5]),question(d[6]),question(d[7]),d[8],question(d[10]),...(remote?[question(l[7])]:[])
    ])
    add(remote?1560:1620,1788,[c[0],question(c[1]),c[2],question(c[3]),c[4],
      ...(remote?[question(c[5]),c[6],question(l[9])]:[]),question(c[7])])
  } else {
    add(0,300,[o[6],topic,question(o[7]),...(isEnglish?[excerpt(0),excerpt(1)]:[]),
      question(o[8]),o[9],question(o[10]),question(o[11]),o[12],u.principle])
    add(300,1020,[
      d[0],question(d[1]),d[2],question(d[3]),d[4],u.example,
      question(d[5]),question(d[6]),...(note?[note[2]]:[]),question(d[7]),d[8],
      ...(isEnglish?[l[6],excerpt(5),excerpt(6),excerpt(7),excerpt(8)]:[]),
      question(d[9]),l[2],...caseStudy(s),question(d[10]),d[11],
      l[3],...exercise(x),question(l[9])
    ])
    const compare = remote ? [t[15],reading,...(source && note?[note[1]]:[])] : isEnglish
      ? [prompt('listen-compare',voice),english] : [l[4],y.example,y.contrast]
    add(1020,1500,[...compare,f[0],f[1],question(f[2]),f[3],f[4],u.contrast,...exercise(u),f[5],question(f[6]),question(f[7])])
    add(1500,1788,[c[0],question(c[1]),c[2],l[5],u.transfer,question(c[3]),c[4],question(c[5]),c[6],question(c[7])])
  }
  add(1788,1800,[c[8]])
  return slots
}
