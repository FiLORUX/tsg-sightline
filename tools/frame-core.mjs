// Finds the drawing viewport a supplier drew round the plan on a raster
// base drawing; independent of the UI.
export function createFrameDetect(){
  // A pixel is ink when its mean channel value is below half scale. Frame
  // lines on exported and scanned sheets sit well below that (60 to 80 on
  // white), while the light grey of hatching and paper tone stays above it.
  const INK=128;
  // A pixel beside a frame line counts as part of the line while it is
  // visibly darker than paper: the anti-aliased half of a line that does not
  // fall on a pixel boundary. The plan itself is never that uniform.
  const HALO=240,HALO_SHARE=0.98,HALO_MAX=2;
  // An edge spans at least 60 % of the raster in its direction, and the
  // viewport encloses at least half of the raster's area: anything smaller
  // is a title block cell, a legend or a detail, not the plan's viewport.
  const SPAN=0.6,AREA=0.5;
  // A frame edge is a line, not a filled band, and it is axis-aligned
  // within 1 px over its length, so a band of consecutive line rows or
  // columns is never thicker than this.
  const BAND_MAX=6;
  // The ends of two edges meet within this many pixels at a corner.
  const CORNER=2;
  // A viewport frame is the outer limit of the plan: beyond it lies only
  // the sheet's margin, which holds at most a border line or two, and on
  // one side the title block. So at least three sides must be clear out to
  // the raster's edge: no more than MARGIN_LINES full-length lines and
  // stray ink under MARGIN_INK of the strip. A rectangle inside the plan
  // (a pitch, a stage, a building's walls) has seating, rooms or doors
  // beyond it and fails; that is what keeps it from cropping the plan.
  const CLEAR_SIDES=3,MARGIN_LINES=2,MARGIN_INK=0.002,MARGIN_GAP=3;

  // Mean channel value per pixel; a transparent pixel is paper.
  function luminance(rgba,width,height){
    const out=new Uint8Array(width*height);
    for(let i=0,o=0;i<out.length;i++,o+=4)out[i]=rgba[o+3]<128?255:((rgba[o]+rgba[o+1]+rgba[o+2])/3)|0;
    return out;
  }

  // The longest run of ink along one row (step 1) or one column (step
  // width), as [start, end] inclusive, or null.
  function longestRun(lum,start,count,step){
    let best=null,from=-1;
    for(let i=0;i<=count;i++){
      const ink=i<count&&lum[start+i*step]<INK;
      if(ink&&from<0)from=i;
      else if(!ink&&from>=0){if(!best||i-from>best[1]-best[0]+1)best=[from,i-1];from=-1}
    }
    return best;
  }

  // Lines along one axis: rows (or columns) whose longest ink run is at
  // least half the required span are grouped into bands of adjacent lines,
  // and each band's coverage is the longest run of the union of its lines,
  // so a line that steps by a pixel along its length is still one line.
  function bands(lum,width,height,vertical){
    const lines=vertical?width:height,along=vertical?height:width,need=Math.ceil(SPAN*along);
    const runs=[];
    for(let i=0;i<lines;i++){
      const run=vertical?longestRun(lum,i,height,width):longestRun(lum,i*width,width,1);
      runs.push(run&&run[1]-run[0]+1>=need/2?run:null);
    }
    const out=[];
    for(let i=0;i<lines;){
      if(!runs[i]){i++;continue}
      let j=i;while(j+1<lines&&runs[j+1])j++;
      if(j-i+1<=BAND_MAX){
        const covered=new Uint8Array(along);
        for(let k=i;k<=j;k++)for(let a=runs[k][0];a<=runs[k][1];a++)covered[a]=1;
        let best=null,from=-1;
        for(let a=0;a<=along;a++){
          const on=a<along&&covered[a];
          if(on&&from<0)from=a;
          else if(!on&&from>=0){if(!best||a-from>best[1]-best[0]+1)best=[from,a-1];from=-1}
        }
        if(best&&best[1]-best[0]+1>=need)out.push({lo:i,hi:j,from:best[0],to:best[1]});
      }
      i=j+1;
    }
    return out;
  }

  // Whether every pixel of a row (or column) segment is at least faintly
  // darker than paper, for nearly all of its length.
  function haloLine(lum,width,index,from,to,vertical){
    let dark=0;
    for(let a=from;a<=to;a++)if(lum[vertical?a*width+index:index*width+a]<HALO)dark++;
    return dark>=HALO_SHARE*(to-from+1);
  }

  // Whether the strip outside one side of a candidate frame is clear: the
  // rows (or columns) from the raster's edge up to the frame line, limited
  // to the frame's extent along that side. A row inked over most of the
  // extent is a margin line; a run of adjacent ones counts once.
  function clearBeyond(lum,width,from,to,a0,a1,vertical){
    if(to<from)return true;
    const len=a1-a0+1;let lines=0,inLine=false,stray=0;
    for(let i=from;i<=to;i++){
      let ink=0;
      for(let a=a0;a<=a1;a++)if(lum[vertical?a*width+i:i*width+a]<INK)ink++;
      const line=ink>=SPAN*len;
      if(line&&!inLine)lines++;
      inLine=line;
      if(!line)stray+=ink;
    }
    return lines<=MARGIN_LINES&&stray<=MARGIN_INK*len*(to-from+1);
  }
  function clearSides(lum,width,height,top,bottom,left,right){
    const x0=left.lo,x1=right.hi,y0=top.lo,y1=bottom.hi;
    return [
      clearBeyond(lum,width,0,top.lo-MARGIN_GAP,x0,x1,false),
      clearBeyond(lum,width,bottom.hi+MARGIN_GAP,height-1,x0,x1,false),
      clearBeyond(lum,width,0,left.lo-MARGIN_GAP,y0,y1,true),
      clearBeyond(lum,width,right.hi+MARGIN_GAP,width-1,y0,y1,true),
    ].filter(Boolean).length>=CLEAR_SIDES;
  }

  // The viewport as whole pixels inside its frame lines: {x, y, width,
  // height}, or null when the raster has no closed frame. Of all the closed
  // rectangles the lines form, the smallest that still qualifies is the
  // viewport: a supplier's sheet nests the plan's viewport inside the
  // sheet border, with the title block's band below it inside the same
  // outer frame, and the viewport is the innermost of those that still
  // holds most of the sheet and has clear margin beyond it.
  function detect(rgba,width,height){
    if(!(width>=32&&height>=32)||rgba.length<width*height*4)return null;
    const lum=luminance(rgba,width,height);
    const rows=bands(lum,width,height,false),cols=bands(lum,width,height,true);
    const covers=(band,a,b)=>band.from<=a+CORNER&&band.to>=b-CORNER;
    const candidates=[];
    for(let t=0;t<rows.length;t++)for(let b=t+1;b<rows.length;b++)for(let l=0;l<cols.length;l++)for(let r=l+1;r<cols.length;r++){
      const top=rows[t],bottom=rows[b],left=cols[l],right=cols[r];
      const x0=left.lo,x1=right.hi,y0=top.lo,y1=bottom.hi;
      if(x1-x0+1<SPAN*width||y1-y0+1<SPAN*height)continue;
      if(!covers(top,x0,x1)||!covers(bottom,x0,x1)||!covers(left,y0,y1)||!covers(right,y0,y1))continue;
      const box={x0:left.hi+1,y0:top.hi+1,x1:right.lo-1,y1:bottom.lo-1};
      const area=(box.x1-box.x0+1)*(box.y1-box.y0+1);
      if(box.x1<box.x0||box.y1<box.y0||area<AREA*width*height)continue;
      candidates.push({...box,area,top,bottom,left,right});
    }
    // The margin check scans whole strips, so it runs smallest first and
    // stops at the first rectangle that passes.
    candidates.sort((a,b)=>a.area-b.area);
    const best=candidates.find(c=>clearSides(lum,width,height,c.top,c.bottom,c.left,c.right));
    if(!best)return null;
    // The anti-aliased half of each frame line belongs to the line.
    for(let n=0;n<HALO_MAX&&best.x1-best.x0>2&&haloLine(lum,width,best.x0,best.y0,best.y1,true);n++)best.x0++;
    for(let n=0;n<HALO_MAX&&best.x1-best.x0>2&&haloLine(lum,width,best.x1,best.y0,best.y1,true);n++)best.x1--;
    for(let n=0;n<HALO_MAX&&best.y1-best.y0>2&&haloLine(lum,width,best.y0,best.x0,best.x1,false);n++)best.y0++;
    for(let n=0;n<HALO_MAX&&best.y1-best.y0>2&&haloLine(lum,width,best.y1,best.x0,best.x1,false);n++)best.y1--;
    return {x:best.x0,y:best.y0,width:best.x1-best.x0+1,height:best.y1-best.y0+1};
  }

  // A short, stable key for a raster's encoded bytes (its data URL), so a
  // raster is examined once however often it is drawn. cyrb53: fast and
  // well spread; the length is part of the key as well.
  function rasterKey(text){
    let h1=0xdeadbeef,h2=0x41c6ce57;
    for(let i=0;i<text.length;i++){const c=text.charCodeAt(i);h1=Math.imul(h1^c,2654435761);h2=Math.imul(h2^c,1597334677)}
    h1=Math.imul(h1^(h1>>>16),2246822507)^Math.imul(h2^(h2>>>13),3266489909);
    h2=Math.imul(h2^(h2>>>16),2246822507)^Math.imul(h1^(h1>>>13),3266489909);
    return text.length.toString(36)+':'+(4294967296*(2097151&h2)+(h1>>>0)).toString(36);
  }

  return {detect,rasterKey};
}
