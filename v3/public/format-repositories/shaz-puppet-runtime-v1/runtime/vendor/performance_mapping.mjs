// How the hoodie body and its front pocket bend while Shaz performs (runtime/performance.mjs). Used by the one renderer when
// renderRigFrame gets performanceRig: true; approved pose recipes keep the original mapping.
// Inverse sampling in model space. Keep both segment transforms defined through
// the joint so that the surface has one continuous set of sample coordinates.
export function torso({current:c,rest:r,currentRadii:cr,restRadii:rr}){
 const joint=c[1],bind=r[1]
 function segment(i){
  const len=Math.hypot(c[i+1].x-c[i].x,c[i+1].y-c[i].y)
  const x=(c[i+1].x-c[i].x)/len,y=(c[i+1].y-c[i].y)/len
  const u=r[i+1].x-r[i].x,v=r[i+1].y-r[i].y,span=Math.hypot(u,v)
  return {x,y,len,map(dx,dy){
   const along=(dx*x+dy*y)/len
   const t=Math.min(1,Math.max(0,1-i+along))
   const cross=(dy*x-dx*y)/span*((1-t)*rr[i]+t*rr[i+1])/((1-t)*cr[i]+t*cr[i+1])
   return {x:bind.x+along*u-cross*v,y:bind.y+along*v+cross*u}
  }}
 }
 const a=segment(0),b=segment(1)
 const width=.45*Math.min(a.len,b.len)*Math.hypot(a.x+b.x,a.y+b.y)
 return point=>{
  const x=point.x-joint.x,y=point.y-joint.y
  const t=.5+.5*(x*(a.x+b.x)+y*(a.y+b.y))/width
  if(t<=0)return a.map(x,y)
  if(t>=1)return b.map(x,y)
  const lo=a.map(x,y),hi=b.map(x,y),w=t*t*(3-2*t)
  return {x:lo.x+(hi.x-lo.x)*w,y:lo.y+(hi.y-lo.y)*w}
 }
}
// A cubic radial interpolant with affine tail. Soften clustered cage samples and
// continue through the outline beyond the cage instead of reverting to identity.
export function pocket({current,rest}){
 const n=current.length,N=n+3
 const unit=Math.max(...current.map(p=>p.x))-Math.min(...current.map(p=>p.x))
 const pts=current.map(p=>({x:p.x/unit,y:p.y/unit}))
 const m=Array.from({length:N},()=>new Float64Array(N+2))
 const cube=q=>q*Math.sqrt(q)
 for(let i=0;i<n;i++){
  const {x,y}=pts[i]
  for(let j=0;j<n;j++)m[i][j]=cube((x-pts[j].x)**2+(y-pts[j].y)**2)
  m[i][i]+=.18
  m[i][n]=m[n][i]=1;m[i][n+1]=m[n+1][i]=x;m[i][n+2]=m[n+2][i]=y
  m[i][N]=rest[i].x-current[i].x;m[i][N+1]=rest[i].y-current[i].y
 }
 for(let i=0;i<N;i++){
  let best=i
  for(let j=i+1;j<N;j++)if(Math.abs(m[j][i])>Math.abs(m[best][i]))best=j
  const pivot=m[best][i]
  if(Math.abs(pivot)<1e-12)throw Error('Degenerate pocket cage')
  ;[m[best],m[i]]=[m[i],m[best]]
  for(let j=i;j<N+2;j++)m[i][j]/=pivot
  for(let j=0;j<N;j++)if(j!==i){
   const f=m[j][i]
   for(let k=i;k<N+2;k++)m[j][k]-=f*m[i][k]
  }
 }
 return p=>{
  const x=p.x/unit,y=p.y/unit
  let sx=p.x+m[n][N]+x*m[n+1][N]+y*m[n+2][N]
  let sy=p.y+m[n][N+1]+x*m[n+1][N+1]+y*m[n+2][N+1]
  for(let j=0;j<n;j++){
   const q=cube((x-pts[j].x)**2+(y-pts[j].y)**2)
   sx+=m[j][N]*q;sy+=m[j][N+1]*q
  }
  return {x:sx,y:sy}
 }
}

// Continue the straight side seams beyond the crop in local garment space.
export function longBody(shape){
 const sample=torso(shape)
 return point=>{
  const q=sample(point)
  const t=Math.min(1,Math.max(0,(q.y+80)/500))
  q.x+=.083*t*t*(3-2*t)*(q.x+360)
  if(q.y>640)q.y=640+195*Math.tanh((q.y-640)/195)
  return q
 }
}
