// Cover letter with the resume's header (docs/documents.md#cover-letters).
#let data = json(sys.inputs.data)

#set document(title: data.title, author: data.contact.name)
#set page(paper: "us-letter", margin: 1in)
#set text(font: "Libertinus Serif", size: 11pt)
#set par(justify: false, leading: 0.65em)
#show link: set text(fill: rgb("#1a3d7c"))

#let dotted(parts) = parts.filter(p => p != none).join([ #h(0.35em) | #h(0.35em) ])

#align(center)[
  #text(size: 17pt, weight: "bold", data.contact.name)
  #v(-0.45em)
  #text(size: 9.5pt)[
    #dotted((
      link("mailto:" + data.contact.email, data.contact.email),
      data.contact.phone,
      data.contact.location,
      ..data.contact.links.map(l => link(l.url, l.display)),
    ))
  ]
]
#v(0.5em)
#line(length: 100%, stroke: 0.5pt + luma(120))
#v(1em)

#data.date

#v(0.6em)
*#data.recipient.role at #data.recipient.company*

#v(0.6em)
Dear #data.recipient.company hiring team,

#for paragraph in data.paragraphs [
  #par(paragraph)
  #v(0.3em)
]

#v(0.3em)
Sincerely,

#data.contact.name
