// ATS-friendly resume (docs/documents.md#resume-layout): single column, real text, standard
// headings in a fixed order. Data comes from the JSON written by src/render.ts.
#let data = json(sys.inputs.data)

#set document(title: data.title, author: data.contact.name)
#set page(paper: "us-letter", margin: (x: 0.7in, y: 0.6in))
#set text(font: "Libertinus Serif", size: 10.5pt)
#set par(justify: false, leading: 0.55em)
#set list(indent: 0.6em, body-indent: 0.5em, spacing: 0.45em)
#show link: set text(fill: rgb("#1a3d7c"))

#let section(title) = {
  v(0.7em)
  text(size: 11pt, weight: "bold", tracking: 0.04em, upper(title))
  v(-0.55em)
  line(length: 100%, stroke: 0.5pt + luma(120))
  v(-0.25em)
}

#let dotted(parts) = parts.filter(p => p != none).join([ #h(0.35em) | #h(0.35em) ])

// Header: name and one contact line.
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

#if data.summary != none [
  #section("Summary")
  #data.summary
]

#section("Experience")
#for role in data.experience [
  #block(above: 0.75em, below: 0.3em)[
    *#role.title*, #role.company#if role.location != none [ (#role.location)]
    #h(1fr) #role.period
  ]
  #list(..role.bullets)
]

#if data.projects.len() > 0 [
  #section("Projects")
  #for project in data.projects [
    #block(above: 0.75em, below: 0.3em)[
      *#project.name*#if project.url != none [ #h(1fr) #link(project.url, project.display)]
    ]
    #list(..project.bullets)
  ]
]

#if data.education.len() > 0 [
  #section("Education")
  #for edu in data.education [
    #block(above: 0.6em, below: 0.3em)[
      *#edu.degree*, #edu.institution
      #if edu.period != none [ #h(1fr) #edu.period ]
    ]
    #if edu.details.len() > 0 [ #list(..edu.details) ]
  ]
]

#if data.skills.len() > 0 [
  #section("Skills")
  #for group in data.skills [
    *#group.name:* #group.skills.join(", ") \
  ]
]
