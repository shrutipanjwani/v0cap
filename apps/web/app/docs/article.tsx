import type { ReactNode } from 'react';
import Link from 'next/link';
import Outline from './outline';
import { pages, type Topic } from './topics';

export type Section = {id:string; title:string; body:ReactNode};

export default function Article({id,title,children,sections}:{
  id:Topic|''; title?:string; children:ReactNode; sections:Section[];
}){
  const index=pages.findIndex(page=>page.id===id);
  return <div className="docs-content">
    <Outline headings={sections.map(({id,title})=>({id,title}))}/>
    <main id="article" tabIndex={-1}>
      <article>
        <h1 className={id?'':'docs-wordmark'}>{title??pages[index].title}</h1>
        {children}
        {sections.map(({id,title,body})=><section key={id}>
          <h2 id={id}><a href={'#'+id} aria-label={'Link to '+title}>#</a>{title}</h2>
          {body}
        </section>)}
      </article>
      <nav className="docs-pager" aria-label="Pager">
        {[pages[index-1],pages[index+1]].map((page,i)=>page&&<Link key={page.id} href={page.href} rel={i?'next':'prev'}>
          <small>{i?'Next':'Previous'} page</small>{page.title}
        </Link>)}
      </nav>
    </main>
  </div>;
}
