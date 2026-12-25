import * as THREE_ from 'three';
import { MapWorld } from './scene.js';
import { T } from './terrain.js';
import { Builder } from './builder.js';
import { facadeMaterial, ST } from './facade.js';
window.THREE = window.THREE && window.THREE.REVISION === '188' ? window.THREE : { ...THREE_ };
window.CTEngine = { MapWorld, T, Builder, facadeMaterial, ST, REVISION: THREE_.REVISION };
