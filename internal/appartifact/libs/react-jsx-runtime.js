var p=Object.create;var n=Object.defineProperty;var T=Object.getOwnPropertyDescriptor;var _=Object.getOwnPropertyNames;var f=Object.getPrototypeOf,A=Object.prototype.hasOwnProperty;var v=(t,r)=>()=>{try{return r||t((r={exports:{}}).exports,r),r.exports}catch(e){throw r=0,e}};var E=(t,r,e,l)=>{if(r&&typeof r=="object"||typeof r=="function")for(let s of _(r))!A.call(t,s)&&s!==e&&n(t,s,{get:()=>r[s],enumerable:!(l=T(r,s))||l.enumerable});return t},i=(t,r,e)=>(E(t,r,"default"),e&&E(e,r,"default")),P=(t,r,e)=>(e=t!=null?p(f(t)):{},E(r||!t||!t.__esModule?n(e,"default",{value:t,enumerable:!0}):e,t));var x=v(o=>{"use strict";var R=Symbol.for("react.transitional.element"),a=Symbol.for("react.fragment");function d(t,r,e){var l=null;if(e!==void 0&&(l=""+e),r.key!==void 0&&(l=""+r.key),"key"in r){e={};for(var s in r)s!=="key"&&(e[s]=r[s])}else e=r;return r=e.ref,{$$typeof:R,type:t,key:l,ref:r!==void 0?r:null,props:e}}o.Fragment=a;o.jsx=d;o.jsxs=d});var k=v((F,j)=>{"use strict";j.exports=x()});var u={};i(u,P(k()));
/*! Bundled license information:

react/cjs/react-jsx-runtime.production.js:
  (**
   * @license React
   * react-jsx-runtime.production.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)
*/
